/**
 * AttendEye — Module Logic
 * Gesture-based classroom attendance and participation tracking.
 * Backend: FastAPI WebSocket on ws://localhost:9876/ws/analyze
 *
 * Two modes:
 *   - Roll Call:     calls each student by name; open_hand held for 2s → PRESENTE
 *   - Participation: free-running; detects raised hands, teacher clicks +1 per student
 */

// ── Constants ─────────────────────────────────────────────────────────────────

const HOLD_TIME            = 2000;  // ms hold to confirm present
const READING_DELAY        = 1500;  // ms before detection starts for each student
const RAISE_ALERT_DURATION = 1500;  // ms to show hand-raise alert in participation mode
const MIN_CONFIDENCE       = 0.6;   // ignore low-confidence hands (face/forearm)

// Gestures that count as "hand raised" for presence and participation
const RAISE_GESTURES = new Set(['open_hand', 'thumbs_up', '5_fingers', '4_fingers']);

/** Keep only hands MediaPipe is reasonably confident about. */
function confidentHands(data) {
  return (data.hands ?? []).filter(
    (h) => typeof h.confidence !== 'number' || h.confidence >= MIN_CONFIDENCE
  );
}

// ── Roll Call State ───────────────────────────────────────────────────────────

let mode             = null;   // 'rollcall' | 'participation'
let students         = [];     // [{name, initials, status, time}]
let className        = '';
let currentStudentIdx = 0;
let phase            = 'idle'; // idle | reading | detecting | confirming | feedback

let holdStart        = null;
let readingTimer     = null;
let rollStartedAt    = null;   // Date, for the saved session (REQ-005)
let savedAttendance  = null;   // last saved session {id, ...} (CSV download)
let knownClasses     = [];     // [{class_name, sessions, last_at, roster}]

// Roll call webcam/WS
let videoEl, canvasEl, ctx, stream, socket, animFrame;

// ── Participation State ───────────────────────────────────────────────────────

let participationCounts = {};  // name → number
let sessionStart        = null;
let timerInterval       = null;
let raiseAlertTimer     = null;
let lastRaiseGesture    = null;

// Participation webcam/WS (separate elements)
let visit = 0; // changes on leaving a mode: a camera that arrives for an earlier one is switched off
let videoElP, canvasElP, ctxP, streamP, socketP, animFrameP;

// ── Student helpers ───────────────────────────────────────────────────────────

/**
 * Parse roster textarea and initialise the students array.
 * Also resets participationCounts.
 */
function initStudents(rosterText, classNameVal) {
  className = classNameVal.trim() || 'Mi Clase';

  students = rosterText
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 0)
    .map(name => {
      const parts = name.split(' ');
      const initials = parts.length >= 2
        ? (parts[0][0] + parts[1][0]).toUpperCase()
        : name.slice(0, 2).toUpperCase();
      return { name, initials, status: 'pending', time: null, markedAt: null, method: null };
    });

  participationCounts = {};
  students.forEach(s => { participationCounts[s.name] = 0; });
}

/** Return initials for a given student name. */
function getInitials(name) {
  const parts = name.split(' ');
  return parts.length >= 2
    ? (parts[0][0] + parts[1][0]).toUpperCase()
    : name.slice(0, 2).toUpperCase();
}

// ── Screen routing ────────────────────────────────────────────────────────────

function showScreen(id) {
  document.querySelectorAll('.ae-screen').forEach(el => el.classList.remove('active'));
  document.getElementById(`screen-${id}`).classList.add('active');
}

// ── Webcam helpers ────────────────────────────────────────────────────────────

/**
 * Start webcam and return {video, canvas, ctx, stream}, or null if the person left the mode meanwhile.
 * Mirrors the pattern from webcam.js.
 */
async function startWebcam(videoId, canvasId) {
  const video  = document.getElementById(videoId);
  const canvas = document.getElementById(canvasId);
  const mine = visit;
  document.querySelectorAll('.ae-cam-error').forEach(e => e.remove()); // from an earlier try

  const mediaStream = await navigator.mediaDevices.getUserMedia({
    video: { width: 640, height: 480, facingMode: 'user' },
  });
  const left = () => {
    if (mine !== visit) mediaStream.getTracks().forEach(t => t.stop());
    return mine !== visit;
  };
  if (left()) return null;
  video.srcObject = mediaStream;

  await new Promise(resolve => {
    video.addEventListener('loadedmetadata', resolve, { once: true });
  });
  if (left()) return null;

  canvas.width  = video.videoWidth  || 640;
  canvas.height = video.videoHeight || 480;

  return { video, canvas, ctx: canvas.getContext('2d'), stream: mediaStream };
}

/** Open a managed HandSocket (auto-reconnect + validation) and return it. */
function openWS(onResult, onError) {
  const s = HO.createHandSource({
    onResult,
    onStatus: (status) => { if (status === 'disconnected' && onError) onError(); },
  });
  s.connect();
  return s;
}

/** Show an error message in a cam wrapper. */
function showCamError(wrapperId, msg) {
  const wrapper = document.querySelector(`#${wrapperId} .ae-cam-wrapper`) ||
                  document.getElementById(wrapperId);
  if (!wrapper) return;

  const div = document.createElement('div');
  div.className = 'ae-cam-error';
  div.style.cssText = `
    position:absolute;inset:0;z-index:30;display:flex;flex-direction:column;
    align-items:center;justify-content:center;text-align:center;
    background:rgba(7,13,26,0.92);color:#ef4444;font-size:0.85rem;padding:16px;gap:8px;
  `;
  div.innerHTML = `<div style="font-size:2rem">📷</div><div>${msg}</div>`;
  wrapper.appendChild(div);
}

// ── Draw landmarks ────────────────────────────────────────────────────────────

/**
 * Draw hand skeleton (connections + dots) from MediaPipe landmarks.
 * IMPORTANT: px = lm.x * w (NO flip — video is drawn mirrored, landmarks are in mirrored space).
 */
function drawHands(drawCtx, hands, w, h) {
  hands.forEach(hand => {
    HO.drawSkeleton(drawCtx, hand.landmarks, w, h, {
      lineColor: '#38bdf8', lineWidth: 2,
      tipColor: '#f0f6ff', tipRadius: 4,
      dotColor: '#f0f6ff', dotRadius: 4,
    });
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  ROLL CALL MODE
// ═══════════════════════════════════════════════════════════════════════════════

async function startRollCall() {
  const rosterText = document.getElementById('ae-roster-input').value;
  const classNameVal = document.getElementById('ae-class-name').value;

  initStudents(rosterText, classNameVal);

  if (students.length === 0) {
    alert('Por favor, ingresa al menos un estudiante en la lista.');
    return;
  }

  mode = 'rollcall';
  rollStartedAt = new Date();
  phase = 'idle';
  currentStudentIdx = 0;
  holdStart = null;

  showScreen('rollcall');
  document.getElementById('ae-class-header').textContent = className;

  populateRosterSidebar();

  // Start webcam
  try {
    const cam = await startWebcam('ae-video', 'ae-canvas');
    if (!cam) return;
    videoEl = cam.video;
    canvasEl = cam.canvas;
    ctx = cam.ctx;
    stream = cam.stream;
  } catch (err) {
    showCamError('screen-rollcall', 'No podemos usar la cámara. ' + HO.cannotSee(err).text);
    return;
  }

  // Connect WebSocket
  socket = openWS(handleRCMessage, () => {
    document.getElementById('ae-gesture-badge').textContent = '⚠️ Sin detección de manos';
  });

  startRCLoop();
  if (phase === 'idle') showStudent(0); // the teacher may have started with the buttons
}

/** Populate the roster sidebar with all students as pending. */
function populateRosterSidebar() {
  const list = document.getElementById('ae-roster-list');
  list.innerHTML = students.map((s, i) => `
    <div class="ae-roster-row" id="ae-roster-row-${i}">
      <span class="ae-roster-row-name">${s.name}</span>
      <span class="ae-badge ae-badge-pending" id="ae-roster-badge-${i}">—</span>
    </div>
  `).join('');
}

/** Update the spotlight and start the reading → detecting cycle for a student. */
function showStudent(idx) {
  // Clear any pending timers / hold state from previous student
  if (readingTimer) { clearTimeout(readingTimer); readingTimer = null; }
  holdStart = null;
  setHoldRing(0, false);

  // Hide feedback
  hideFeedback();

  if (idx >= students.length) {
    finishRollCall();
    return;
  }

  currentStudentIdx = idx;
  const s = students[idx];

  // Spotlight
  document.getElementById('ae-student-avatar').textContent = s.initials;
  document.getElementById('ae-student-name').textContent   = s.name;
  document.getElementById('ae-student-status-msg').textContent = '¿Estás presente? Levanta la mano 🖐️';

  // Progress
  const pct = (idx / students.length) * 100;
  document.getElementById('ae-rc-progress-fill').style.width = `${pct}%`;
  document.getElementById('ae-rc-progress-text').textContent = `${idx + 1} / ${students.length}`;

  // Highlight in sidebar
  document.querySelectorAll('.ae-roster-row').forEach(r => r.classList.remove('active-student'));
  const row = document.getElementById(`ae-roster-row-${idx}`);
  if (row) { row.classList.add('active-student'); row.scrollIntoView({ block: 'nearest' }); }

  // READING phase
  phase = 'reading';
  document.getElementById('ae-cam-instruction').textContent = `Preparando… ${s.name}`;
  document.getElementById('ae-gesture-badge').textContent = 'Sin mano detectada';

  readingTimer = setTimeout(() => {
    if (phase === 'reading') {
      phase = 'detecting';
      document.getElementById('ae-cam-instruction').textContent = `🖐️ Levanta la mano, ${s.name}`;
    }
  }, READING_DELAY);
}

/** Mark a student present / absent / skipped and advance (method: 'gesture' | 'manual'). */
function markStudent(idx, status, method = 'manual') {
  if (idx >= students.length) return;

  // Guard: prevent double-mark from button + gesture race
  if (students[idx].status !== 'pending') return;

  phase = 'feedback';

  students[idx].status = status;
  students[idx].time   = new Date().toLocaleTimeString();
  students[idx].markedAt = new Date().toISOString();
  students[idx].method   = method;

  // Update sidebar badge
  const badgeEl = document.getElementById(`ae-roster-badge-${idx}`);
  if (badgeEl) {
    if (status === 'present') {
      badgeEl.className = 'ae-badge ae-badge-present';
      badgeEl.textContent = '✅';
    } else if (status === 'absent') {
      badgeEl.className = 'ae-badge ae-badge-absent';
      badgeEl.textContent = '❌';
    } else {
      badgeEl.className = 'ae-badge ae-badge-skipped';
      badgeEl.textContent = '⏭';
    }
  }

  // Stop hold ring immediately
  holdStart = null;
  setHoldRing(0, false);

  // Show feedback overlay on cam
  if (status === 'present') {
    showFeedback('✅ ¡Presente!', 'present');
  } else if (status === 'absent') {
    showFeedback('❌ Ausente', 'absent');
  }
  // skipped: no overlay

  setTimeout(() => showStudent(idx + 1), 800);
}

// ── Roll Call render loop ─────────────────────────────────────────────────────

function startRCLoop() {
  function loop() {
    animFrame = requestAnimationFrame(loop);

    if (!stream || videoEl.readyState < 2) return;

    const w = canvasEl.width;
    const h = canvasEl.height;

    HO.drawMirroredVideo(ctx, videoEl, w, h);

    const shouldSend = phase === 'reading' || phase === 'detecting' || phase === 'confirming';
    if (shouldSend && socket) socket.sendFrame(canvasEl, 0.6);

    // Animate hold ring in confirming phase
    if (phase === 'confirming' && holdStart !== null) {
      const progress = Math.min((Date.now() - holdStart) / HOLD_TIME, 1);
      setHoldRing(progress, true);
      if (progress >= 1) {
        markStudent(currentStudentIdx, 'present', 'gesture');
      }
    }
  }
  loop();
}

// ── Roll Call WS handler ──────────────────────────────────────────────────────

function handleRCMessage(data) {
  if (phase !== 'detecting' && phase !== 'confirming') return;

  const hands = confidentHands(data);
  drawHands(ctx, hands, canvasEl.width, canvasEl.height);

  const badge = document.getElementById('ae-gesture-badge');

  if (hands.length === 0) {
    badge.textContent = 'Sin mano detectada';
    if (phase === 'confirming') {
      phase = 'detecting';
      holdStart = null;
      setHoldRing(0, false);
    }
    return;
  }

  const hand    = hands[0];
  const gesture = hand.gesture ?? '';
  badge.textContent = HO.gestureLabel(gesture) || 'mano detectada';

  const isRaised = RAISE_GESTURES.has(gesture);

  if (!isRaised) {
    if (phase === 'confirming') {
      phase = 'detecting';
      holdStart = null;
      setHoldRing(0, false);
    }
    return;
  }

  // Start or continue hold
  if (phase === 'detecting') {
    phase     = 'confirming';
    holdStart = Date.now();
  }
  // Continued hold is handled in the render loop (time-based)
}

// ── Hold ring helpers ─────────────────────────────────────────────────────────

function setHoldRing(progress, visible) {
  const ring     = document.getElementById('ae-hold-ring');
  const ringFill = document.getElementById('ae-ring-fill');
  if (!ring || !ringFill) return;

  ring.style.display = visible ? 'block' : 'none';
  const offset = 314 * (1 - Math.min(progress, 1));
  ringFill.style.strokeDashoffset = offset;
}

// ── Feedback overlay helpers ──────────────────────────────────────────────────

function showFeedback(text, type) {
  const el = document.getElementById('ae-feedback');
  if (!el) return;
  el.textContent = text;
  el.className   = `ae-feedback ${type} show`;
}

function hideFeedback() {
  const el = document.getElementById('ae-feedback');
  if (!el) return;
  el.className = 'ae-feedback';
  el.textContent = '';
}

// ── Finish roll call ──────────────────────────────────────────────────────────

function finishRollCall() {
  stopRollCall();

  const presentList  = students.filter(s => s.status === 'present');
  const absentList   = students.filter(s => s.status !== 'present');
  const presentCount = presentList.length;
  const totalCount   = students.length;
  const pct          = totalCount > 0 ? Math.round((presentCount / totalCount) * 100) : 0;

  // Stats
  document.getElementById('ae-stat-present').textContent = presentCount;
  document.getElementById('ae-stat-absent').textContent  = totalCount - presentCount;
  document.getElementById('ae-stat-rate').textContent    = `${pct}%`;
  document.getElementById('ae-results-title').textContent = 'Asistencia Completada';
  document.getElementById('ae-results-class').textContent = className;

  // Full list
  const listEl = document.getElementById('ae-results-list');
  listEl.innerHTML = students.map(s => {
    const isPresent = s.status === 'present';
    const badge = isPresent
      ? `<span class="ae-badge ae-badge-present">✅ Presente</span>`
      : `<span class="ae-badge ae-badge-absent">❌ ${s.status === 'absent' ? 'Ausente' : 'Omitido'}</span>`;
    const timeStr = s.time ? `<span class="ae-results-row-time">${s.time}</span>` : '';
    return `
      <div class="ae-results-row ${isPresent ? 'present-row' : 'absent-row'}">
        ${badge}
        <span>${s.name}</span>
        ${timeStr}
      </div>`;
  }).join('');

  // Text report
  const now       = new Date();
  const dateStr   = now.toLocaleDateString('es-ES', { weekday:'long', year:'numeric', month:'long', day:'numeric' });
  const timeStr   = now.toLocaleTimeString();
  const separator = '─'.repeat(33);

  const presentLines = presentList.length > 0
    ? presentList.map(s => `  ✅ ${s.name}${s.time ? ` — ${s.time}` : ''}`).join('\n')
    : '  (ninguno)';

  const absentLines = absentList.length > 0
    ? absentList.map(s => `  ❌ ${s.name}`).join('\n')
    : '  (ninguno)';

  const report = [
    'REPORTE DE ASISTENCIA',
    `Clase: ${className}`,
    `Fecha: ${dateStr}`,
    `Hora:  ${timeStr}`,
    separator,
    `PRESENTES (${presentList.length}):`,
    presentLines,
    `AUSENTES (${absentList.length}):`,
    absentLines,
    separator,
    `Asistencia: ${presentCount}/${totalCount} (${pct}%)`,
  ].join('\n');

  document.getElementById('ae-export-text').value = report;

  // Enable PDF export button when there are registered students
  const btnPDF = document.getElementById('ae-btn-export-pdf');
  if (btnPDF) btnPDF.disabled = (totalCount === 0);

  showScreen('results');
  saveRollCall();
}

/** Stop roll call: cancel animation, close WS, stop media. */
function stopRollCall() {
  visit++;
  if (animFrame)    { cancelAnimationFrame(animFrame); animFrame = null; }
  if (readingTimer) { clearTimeout(readingTimer);      readingTimer = null; }
  if (stream)       { stream.getTracks().forEach(t => t.stop()); stream = null; }
  if (socket)       { socket.close(); socket = null; }
  phase     = 'idle';
  holdStart = null;
}

// ═══════════════════════════════════════════════════════════════════════════════
//  PARTICIPATION MODE
// ═══════════════════════════════════════════════════════════════════════════════

async function startParticipation() {
  const rosterText   = document.getElementById('ae-roster-input').value;
  const classNameVal = document.getElementById('ae-class-name').value;

  initStudents(rosterText, classNameVal);

  if (students.length === 0) {
    alert('Por favor, ingresa al menos un estudiante en la lista.');
    return;
  }

  mode = 'participation';
  lastRaiseGesture = null;

  showScreen('participation');
  document.getElementById('ae-part-class-header').textContent = className;

  populateParticipationBoard();

  // Start webcam
  try {
    const cam = await startWebcam('ae-video-p', 'ae-canvas-p');
    if (!cam) return;
    videoElP = cam.video;
    canvasElP = cam.canvas;
    ctxP = cam.ctx;
    streamP = cam.stream;
  } catch (err) {
    showCamError('screen-participation', 'No podemos usar la cámara. ' + HO.cannotSee(err).text);
    return;
  }

  // Connect WebSocket
  socketP = openWS(handlePartMessage, () => {
    document.getElementById('ae-gesture-badge-p').textContent = '⚠️ Sin detección de manos';
  });

  startPartLoop();
  startSessionTimer();
}

/** Build the participation board rows. */
function populateParticipationBoard() {
  const list = document.getElementById('ae-part-list');
  list.innerHTML = students.map(s => `
    <div class="ae-part-row" id="ae-part-row-${safeDomId(s.name)}">
      <div class="ae-part-avatar">${s.initials}</div>
      <div class="ae-part-name">${s.name}</div>
      <div class="ae-part-count" id="ae-part-count-${safeDomId(s.name)}">0</div>
      <div class="ae-part-bar-wrap">
        <div class="ae-part-bar" id="ae-part-bar-${safeDomId(s.name)}"></div>
      </div>
      <button class="ae-part-plus" data-name="${s.name}">+1</button>
    </div>
  `).join('');

  // Wire +1 buttons
  list.querySelectorAll('.ae-part-plus').forEach(btn => {
    btn.addEventListener('click', () => logParticipation(btn.dataset.name));
  });
}

/** Convert a student name to a safe DOM id fragment. */
function safeDomId(name) {
  return name.replace(/[^a-zA-Z0-9]/g, '_');
}

/** Increment participation count for one student and refresh bar widths. */
function logParticipation(name) {
  if (!(name in participationCounts)) return;

  participationCounts[name]++;

  // Find max to scale bars relatively
  const maxCount = Math.max(1, ...Object.values(participationCounts));

  students.forEach(s => {
    const domId = safeDomId(s.name);
    const countEl = document.getElementById(`ae-part-count-${domId}`);
    const barEl   = document.getElementById(`ae-part-bar-${domId}`);
    if (countEl) countEl.textContent = participationCounts[s.name];
    if (barEl)   barEl.style.width   = `${(participationCounts[s.name] / maxCount) * 100}%`;
  });

  // Bump animation on the updated row
  const rowEl = document.getElementById(`ae-part-row-${safeDomId(name)}`);
  if (rowEl) {
    rowEl.classList.remove('bumped');
    void rowEl.offsetWidth; // force reflow
    rowEl.classList.add('bumped');
    rowEl.addEventListener('animationend', () => rowEl.classList.remove('bumped'), { once: true });
  }
}

// ── Participation render loop ─────────────────────────────────────────────────

function startPartLoop() {
  function loop() {
    animFrameP = requestAnimationFrame(loop);

    if (!streamP || videoElP.readyState < 2) return;

    const w = canvasElP.width;
    const h = canvasElP.height;

    HO.drawMirroredVideo(ctxP, videoElP, w, h);

    if (socketP) socketP.sendFrame(canvasElP, 0.6);
  }
  loop();
}

// ── Participation WS handler ──────────────────────────────────────────────────

function handlePartMessage(data) {
  const hands = confidentHands(data);
  drawHands(ctxP, hands, canvasElP.width, canvasElP.height);

  const badge = document.getElementById('ae-gesture-badge-p');

  if (hands.length === 0) {
    badge.textContent = 'Sin mano detectada';
    lastRaiseGesture  = null;
    return;
  }

  const gesture = hands[0].gesture ?? '';
  badge.textContent = HO.gestureLabel(gesture) || 'mano detectada';

  // Flash raise alert only on a new raise gesture (not every frame)
  const isRaised = RAISE_GESTURES.has(gesture);
  if (isRaised && gesture !== lastRaiseGesture) {
    showRaiseAlert();
  }
  lastRaiseGesture = isRaised ? gesture : null;
}

function showRaiseAlert() {
  const el = document.getElementById('ae-raise-alert');
  if (!el) return;

  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');

  if (raiseAlertTimer) clearTimeout(raiseAlertTimer);
  raiseAlertTimer = setTimeout(() => {
    el.classList.remove('show');
    raiseAlertTimer = null;
  }, RAISE_ALERT_DURATION);
}

// ── Session timer ─────────────────────────────────────────────────────────────

function startSessionTimer() {
  sessionStart = Date.now();
  const timerEl = document.getElementById('ae-timer');

  timerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - sessionStart) / 1000);
    const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const ss = String(elapsed % 60).padStart(2, '0');
    if (timerEl) timerEl.textContent = `${mm}:${ss}`;
  }, 1000);
}

/** Stop participation: cancel frames, close WS, stop media, clear timer. */
function stopParticipation() {
  visit++;
  if (animFrameP)    { cancelAnimationFrame(animFrameP); animFrameP = null; }
  if (timerInterval) { clearInterval(timerInterval);      timerInterval = null; }
  if (raiseAlertTimer) { clearTimeout(raiseAlertTimer);   raiseAlertTimer = null; }
  if (streamP)       { streamP.getTracks().forEach(t => t.stop()); streamP = null; }
  if (socketP)       { socketP.close(); socketP = null; }
  lastRaiseGesture = null;
}

// ═══════════════════════════════════════════════════════════════════════════════
//  SAVED SESSIONS (REQ-005)
// ═══════════════════════════════════════════════════════════════════════════════

const L = HO.Learning;

function setMsg(el, text, kind) {
  el.className = el.className.replace(/\s*\b(ok|warn)\b/g, '') + (kind ? ' ' + kind : '');
  el.textContent = text;
  el.hidden = !text;
}

async function saveRollCall() {
  const status = document.getElementById('ae-save');
  const btnCsv = document.getElementById('ae-btn-csv');
  btnCsv.hidden = true;
  savedAttendance = null;
  if (!students.length) return;
  setMsg(status, 'Guardando la asistencia…');
  try {
    savedAttendance = await L.request('/api/attendance', { admin: true, body: {
      mode: 'rollcall', class_name: className,
      started_at: (rollStartedAt || new Date()).toISOString(), ended_at: new Date().toISOString(),
      records: students.map(s => ({
        student_name: s.name, status: s.status, marked_at: s.markedAt, method: s.method,
      })),
    } });
    setMsg(status, 'Asistencia guardada en el historial.', 'ok');
    btnCsv.hidden = false;
  } catch (err) {
    setMsg(status, `No se pudo guardar la asistencia: ${err.message}`, 'warn');
    const retry = document.createElement('button');
    retry.className = 'ae-btn ae-btn-ghost ae-btn-sm';
    retry.textContent = 'Reintentar';
    retry.addEventListener('click', saveRollCall);
    status.append(retry);
  }
}

async function saveParticipation() {
  const started = sessionStart ? new Date(sessionStart) : new Date();
  stopParticipation();
  const msg = document.getElementById('ae-setup-msg');
  showScreen('setup');
  setMsg(msg, 'Guardando la participación…');
  try {
    await L.request('/api/attendance', { admin: true, body: {
      mode: 'participation', class_name: className,
      started_at: started.toISOString(), ended_at: new Date().toISOString(),
      records: students.map(s => ({ student_name: s.name, participations: participationCounts[s.name] || 0 })),
    } });
    const total = Object.values(participationCounts).reduce((a, b) => a + b, 0);
    setMsg(msg, `Participación de «${className}» guardada (${total} intervenciones).`, 'ok');
    loadClasses();
    if (!document.getElementById('ae-history').hidden) renderHistory();
  } catch (err) {
    setMsg(msg, `No se pudo guardar la participación: ${err.message}`, 'warn');
  }
}

async function downloadCsv(id) {
  try {
    const res = await L.request(`/api/attendance/${encodeURIComponent(id)}/export.csv?tz=${-new Date().getTimezoneOffset()}`,
      { admin: true, raw: true });
    const name = (/filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '') || [])[1] || 'asistencia.csv';
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    alert('No se pudo descargar el CSV: ' + err.message);
  }
}

/** Fill the class-name suggestions; never prompts for the token on page load. */
async function loadClasses() {
  try {
    knownClasses = await L.request('/api/attendance/classes', { admin: true, prompt: false });
  } catch (_) {
    knownClasses = [];
  }
  const dl = document.getElementById('ae-classes');
  dl.replaceChildren(...knownClasses.map(c => Object.assign(document.createElement('option'), { value: c.class_name })));
  updateLastRosterButton();
}

function savedClass() {
  const name = document.getElementById('ae-class-name').value.trim();
  return knownClasses.find(c => c.class_name === name) || null;
}

function updateLastRosterButton() {
  const c = savedClass();
  const btn = document.getElementById('ae-btn-last-roster');
  btn.hidden = !c;
  if (c) btn.textContent = `📋 Usar la lista guardada de «${c.class_name}» (${c.roster.length})`;
}

async function renderHistory() {
  const box = document.getElementById('ae-history');
  box.hidden = false;
  box.replaceChildren(Object.assign(document.createElement('p'), { className: 'ae-empty', textContent: 'Cargando…' }));
  let rows;
  try {
    rows = await L.request('/api/attendance?limit=30', { admin: true });
  } catch (err) {
    box.firstChild.textContent = 'No se pudo cargar el historial: ' + err.message;
    return;
  }
  if (!rows.length) {
    box.firstChild.textContent = 'Todavía no hay sesiones guardadas.';
    return;
  }
  const fmt = new Intl.DateTimeFormat('es-EC', { dateStyle: 'short', timeStyle: 'short' });
  const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text, className: cls || '' });
  const table = document.createElement('table');
  const head = document.createElement('tr');
  ['Fecha', 'Clase', 'Tipo', 'Resultado', ''].forEach(h => head.append(el('th', h)));
  table.append(head);
  for (const r of rows) {
    const tr = document.createElement('tr');
    const result = r.mode === 'rollcall'
      ? `📋 ${r.present}/${r.total} · ${r.rate == null ? '—' : Math.round(r.rate * 100) + ' %'}`
      : `🙋 ${r.participations} interv.`;
    tr.append(el('td', fmt.format(new Date(r.started_at))), el('td', r.class_name),
      el('td', r.mode === 'rollcall' ? 'Lista' : 'Participación'), el('td', result, 'num'));
    const act = el('td', '', 'act');
    const csv = el('button', '⬇ CSV', 'ae-btn ae-btn-ghost ae-btn-sm');
    csv.addEventListener('click', () => downloadCsv(r.id));
    const del = el('button', '🗑', 'ae-btn ae-btn-ghost ae-btn-sm');
    del.title = del.ariaLabel = 'Eliminar';
    del.addEventListener('click', async () => {
      if (!confirm(`¿Eliminar la sesión de «${r.class_name}» del ${fmt.format(new Date(r.started_at))}?`)) return;
      try {
        await L.request(`/api/attendance/${encodeURIComponent(r.id)}`, { admin: true, method: 'DELETE' });
        renderHistory();
        loadClasses();
      } catch (err) {
        alert('No se pudo eliminar: ' + err.message);
      }
    });
    act.append(csv, del);
    tr.append(act);
    table.append(tr);
  }
  box.replaceChildren(table);
}

// ── Reset to setup ────────────────────────────────────────────────────────────

function resetToSetup() {
  stopRollCall();
  stopParticipation();
  mode = null;
  students = [];
  participationCounts = {};
  showScreen('setup');
  loadClasses();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  PDF EXPORT
// ═══════════════════════════════════════════════════════════════════════════════

function openPDFModal() {
  const modal = document.getElementById('ae-pdf-modal');
  if (!modal) return;
  modal.classList.add('ae-modal-visible');
  modal.setAttribute('aria-hidden', 'false');
  const input = document.getElementById('ae-modal-teacher-input');
  if (input) { input.value = ''; setTimeout(() => input.focus(), 50); }
}

function closePDFModal() {
  const modal = document.getElementById('ae-pdf-modal');
  if (!modal) return;
  modal.classList.remove('ae-modal-visible');
  modal.setAttribute('aria-hidden', 'true');
}

/**
 * Genera y descarga el reporte de asistencia como PDF.
 * @param {string} teacherName - Nombre del docente para el encabezado
 * @param {Array<{name:string, status:string, time:string|null}>} records
 */
function exportToPDF(teacherName, records) {
  if (!window.jspdf) {
    alert('La librería PDF no está disponible. Verifica tu conexión a internet.');
    return;
  }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  const now        = new Date();
  const dateLabel  = now.toLocaleDateString('es-ES', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const timeLabel  = now.toLocaleTimeString('es-ES');
  const presentCount  = records.filter(r => r.status === 'present').length;
  const absentCount   = records.filter(r => r.status !== 'present').length;
  const pct           = records.length > 0 ? Math.round((presentCount / records.length) * 100) : 0;

  const ACCENT  = [0, 122, 204];    // blue
  const SUCCESS = [34, 197, 94];    // green
  const DANGER  = [239, 68, 68];    // red
  const GREY    = [100, 116, 139];
  const LIGHT   = [241, 245, 249];
  const WHITE   = [255, 255, 255];
  const DARK    = [15, 23, 42];

  const pageW = doc.internal.pageSize.getWidth();
  const margin = 14;
  let y = 0;

  // ── Header bar ────────────────────────────────────────────────────────────
  doc.setFillColor(...ACCENT);
  doc.rect(0, 0, pageW, 28, 'F');

  doc.setTextColor(...WHITE);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('HandsOnEdu — Plataforma Educativa Inclusiva', margin, 11);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text('Registro de Asistencia — AttendEye', margin, 19);
  doc.setFontSize(9);
  doc.text('HandsOnEdu · Plataforma educativa de gestos', margin, 25.5);

  y = 36;

  // ── Session metadata box ──────────────────────────────────────────────────
  doc.setFillColor(...LIGHT);
  doc.roundedRect(margin, y, pageW - margin * 2, 28, 2, 2, 'F');

  doc.setTextColor(...DARK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('Docente:',    margin + 4, y + 7);
  doc.text('Clase:',      margin + 4, y + 14);
  doc.text('Fecha:',      margin + 4, y + 21);

  doc.setFont('helvetica', 'normal');
  doc.text(teacherName || '—',     margin + 26, y + 7);
  doc.text(className   || '—',     margin + 26, y + 14);
  doc.text(`${dateLabel}  ·  ${timeLabel}`, margin + 26, y + 21);

  y += 34;

  // ── Summary stats ─────────────────────────────────────────────────────────
  const boxW  = (pageW - margin * 2 - 8) / 3;
  const stats = [
    { label: 'Presentes',  value: presentCount, color: SUCCESS },
    { label: 'Ausentes',   value: absentCount,  color: DANGER  },
    { label: 'Asistencia', value: `${pct}%`,    color: ACCENT  },
  ];

  stats.forEach((stat, i) => {
    const x = margin + i * (boxW + 4);
    doc.setFillColor(...stat.color);
    doc.roundedRect(x, y, boxW, 16, 2, 2, 'F');
    doc.setTextColor(...WHITE);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(String(stat.value), x + boxW / 2, y + 8.5, { align: 'center' });
    doc.setFontSize(7);
    doc.setFont('helvetica', 'normal');
    doc.text(stat.label, x + boxW / 2, y + 13.5, { align: 'center' });
  });

  y += 22;

  // ── Attendance table ──────────────────────────────────────────────────────
  doc.setTextColor(...DARK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('Detalle de asistencia', margin, y);
  y += 4;

  const statusLabel = s => {
    if (s === 'present') return 'Presente';
    if (s === 'absent')  return 'Ausente';
    return 'Omitido';
  };

  const tableBody = records.map((r, i) => [
    i + 1,
    r.name,
    statusLabel(r.status),
    r.time || '—',
  ]);

  doc.autoTable({
    startY: y,
    head: [['#', 'Nombre del estudiante', 'Estado', 'Hora de registro']],
    body: tableBody,
    margin: { left: margin, right: margin },
    headStyles: {
      fillColor: ACCENT,
      textColor: WHITE,
      fontStyle: 'bold',
      fontSize: 9,
    },
    bodyStyles: { fontSize: 8.5, textColor: DARK },
    alternateRowStyles: { fillColor: LIGHT },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center' },
      2: { cellWidth: 26, halign: 'center' },
      3: { cellWidth: 32, halign: 'center' },
    },
    didDrawCell(data) {
      if (data.section === 'body' && data.column.index === 2) {
        const status = records[data.row.index]?.status;
        if (status === 'present') {
          doc.setTextColor(...SUCCESS);
        } else {
          doc.setTextColor(...DANGER);
        }
        doc.setFontSize(8.5);
        doc.text(
          statusLabel(status),
          data.cell.x + data.cell.width / 2,
          data.cell.y + data.cell.height / 2 + 1,
          { align: 'center' }
        );
        // Reset color for next cell
        doc.setTextColor(...DARK);
        // Prevent default text draw for this cell
        data.cell.text = [];
      }
    },
  });

  y = doc.lastAutoTable.finalY + 10;

  // ── Signature field ───────────────────────────────────────────────────────
  if (y > 240) { doc.addPage(); y = 20; }

  doc.setDrawColor(...GREY);
  doc.setLineWidth(0.3);
  doc.line(margin, y + 14, margin + 80, y + 14);

  doc.setTextColor(...GREY);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('Nombre y firma del docente', margin, y + 19);
  doc.text(`Generado por AttendEye — HandsOnEdu · ${now.toISOString()}`, margin, y + 26);

  // ── Save ──────────────────────────────────────────────────────────────────
  const filename = `asistencia-${now.toISOString().split('T')[0]}.pdf`;
  doc.save(filename);
}

// ═══════════════════════════════════════════════════════════════════════════════
//  EVENT WIRING
// ═══════════════════════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', () => {

  // ── Setup screen ────────────────────────────────────────────────────────────
  document.getElementById('btn-roll-call').addEventListener('click', startRollCall);
  document.getElementById('btn-participation').addEventListener('click', startParticipation);

  // ── Roll call controls ───────────────────────────────────────────────────────
  document.getElementById('ae-class-name').addEventListener('input', updateLastRosterButton);
  document.getElementById('ae-btn-last-roster').addEventListener('click', () => {
    const c = savedClass();
    if (c) document.getElementById('ae-roster-input').value = c.roster.join('\n');
  });
  document.getElementById('ae-btn-history').addEventListener('click', () => {
    const box = document.getElementById('ae-history');
    if (box.hidden) renderHistory(); else box.hidden = true;
  });
  loadClasses();

  document.getElementById('ae-btn-present').addEventListener('click', () => {
    markStudent(currentStudentIdx, 'present');
  });
  document.getElementById('ae-btn-absent').addEventListener('click', () => {
    markStudent(currentStudentIdx, 'absent');
  });
  document.getElementById('ae-btn-skip').addEventListener('click', () => {
    markStudent(currentStudentIdx, 'skipped');
  });
  document.getElementById('ae-btn-exit-rc').addEventListener('click', () => {
    stopRollCall();
    showScreen('setup');
  });

  // ── Participation controls ───────────────────────────────────────────────────
  document.getElementById('ae-btn-save-part').addEventListener('click', saveParticipation);
  document.getElementById('ae-btn-exit-part').addEventListener('click', () => {
    const total = Object.values(participationCounts).reduce((a, b) => a + b, 0);
    if (total && !confirm('¿Salir sin guardar la participación registrada?')) return;
    stopParticipation();
    showScreen('setup');
  });
  document.getElementById('ae-btn-csv').addEventListener('click', () => {
    if (savedAttendance) downloadCsv(savedAttendance.id);
  });

  // ── Results screen ───────────────────────────────────────────────────────────
  document.getElementById('ae-btn-copy').addEventListener('click', () => {
    const ta = document.getElementById('ae-export-text');
    navigator.clipboard.writeText(ta.value).then(() => {
      const btn = document.getElementById('ae-btn-copy');
      const orig = btn.textContent;
      btn.textContent = '✅ Copiado';
      setTimeout(() => { btn.textContent = orig; }, 1500);
    }).catch(() => {
      ta.select();
      document.execCommand('copy');
    });
  });
  document.getElementById('ae-btn-new-session').addEventListener('click', resetToSetup);
  document.getElementById('ae-btn-home').addEventListener('click', () => {
    window.location.href = '/';
  });

  // ── PDF export ────────────────────────────────────────────────────────────
  document.getElementById('ae-btn-export-pdf').addEventListener('click', openPDFModal);

  document.getElementById('ae-modal-cancel').addEventListener('click', closePDFModal);

  document.getElementById('ae-pdf-modal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closePDFModal();
  });

  document.getElementById('ae-modal-generate').addEventListener('click', () => {
    const name = document.getElementById('ae-modal-teacher-input').value.trim();
    if (!name) {
      document.getElementById('ae-modal-teacher-input').focus();
      return;
    }
    closePDFModal();
    exportToPDF(name, students);
  });

  document.getElementById('ae-modal-teacher-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('ae-modal-generate').click();
    if (e.key === 'Escape') closePDFModal();
  });
});
