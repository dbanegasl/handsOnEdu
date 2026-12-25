/**
 * GestiEdu — Game Logic
 * Gesture-based educational quiz: answer questions by showing hand gestures.
 * Backend: FastAPI WebSocket on ws://localhost:9876/ws/analyze
 */

// ── Constants ────────────────────────────────────────────────────────────────

const HOLD_DURATION   = 1800;  // ms to hold gesture to confirm answer
const READING_DELAY   = 2000;  // ms before gesture detection activates on new question
const FEEDBACK_DURATION = 1500; // ms to show correct/incorrect feedback
const CIRCUMFERENCE   = 2 * Math.PI * 44; // SVG arc circumference (r=44)
const MIN_CONFIDENCE  = 0.6;   // ignore low-confidence hands (face/forearm false positives)

// Numeral emojis for 3 and 4 — no Unicode emoji shows 3 or 4 raised fingers, so
// the hand-shape cue lives in the question hint instead.
const FINGER_EMOJI = { 1: '☝️', 2: '✌️', 3: '3️⃣', 4: '4️⃣', 5: '✋' };
// The emojis are what results have stored since v0.5; the screen shows the 3D hand's pictures.
const HAND_OF = { '☝️': 'one', '✌️': 'two', '3️⃣': 'three', '4️⃣': 'four', '✋': 'five', '👍': 'thumbs-up', '✊': 'fist' };
const handOf = (emoji, alt) => (HAND_OF[emoji] ? HO.handIcon(HAND_OF[emoji], alt) : emoji);

// ── Questions ────────────────────────────────────────────────────────────────

const QUESTIONS = [
  {
    type: 'counting', subject: 'Matemáticas', emoji: '📚',
    visual: '⭐⭐⭐', text: '¿Cuántas estrellas hay?',
    answer: 3, hint: 'Muestra 3 dedos {three}',
  },
  {
    type: 'truefalse', subject: 'Matemáticas', emoji: '🔢',
    text: '¿2 + 2 = 4?',
    answer: true, hint: '{thumbs-up} Verdadero  ·  {fist} Falso',
  },
  {
    type: 'counting', subject: 'Ciencias', emoji: '🌿',
    visual: '🐶🐱🐭🐹', text: '¿Cuántos animales hay?',
    answer: 4, hint: 'Muestra 4 dedos {four}',
  },
  {
    type: 'choice', subject: 'Ciencias', emoji: '🌿',
    text: '¿Qué animal puede volar?',
    options: ['🐟 Pez', '🦅 Águila', '🐕 Perro'], answer: 2,
    hint: '{one} Pez  ·  {two} Águila  ·  {three} Perro',
  },
  {
    type: 'truefalse', subject: 'Ciencias', emoji: '🌿',
    text: '¿El sol sale por la noche?',
    answer: false, hint: '{thumbs-up} Verdadero  ·  {fist} Falso',
  },
  {
    type: 'counting', subject: 'Matemáticas', emoji: '📚',
    visual: '🍎🍊🍋🍇🍓', text: '¿Cuántas frutas hay?',
    answer: 5, hint: 'Muestra 5 dedos {five}',
  },
  {
    type: 'choice', subject: 'Lengua', emoji: '📖',
    text: '¿Cuál es la fruta amarilla?',
    options: ['🍎 Manzana', '🍌 Banano', '🍇 Uvas'], answer: 2,
    hint: '{one} Manzana  ·  {two} Banano  ·  {three} Uvas',
  },
  {
    type: 'truefalse', subject: 'Matemáticas', emoji: '🔢',
    text: '¿3 + 3 = 6?',
    answer: true, hint: '{thumbs-up} Verdadero  ·  {fist} Falso',
  },
  {
    type: 'counting', subject: 'Matemáticas', emoji: '📚',
    visual: '🌟🌟', text: '¿Cuántas estrellas ves?',
    answer: 2, hint: 'Muestra 2 dedos {two}',
  },
  {
    type: 'choice', subject: 'Ciencias', emoji: '🌿',
    text: '¿Qué necesita una planta para crecer?',
    options: ['💧 Agua y sol', '🍕 Pizza', '📱 Celular'], answer: 1,
    hint: '{one} Agua y sol  ·  {two} Pizza  ·  {three} Celular',
  },
];

// ── Game state ────────────────────────────────────────────────────────────────

const GAME = {
  state: 'idle',        // idle | reading | detecting | confirming | feedback | results
  qIndex: 0,
  score: 0,
  correctCount: 0,
  results: [],          // [{correct, gestureUsed, expected}]
  holdStart: null,
  currentAnswer: null,
  readingTimer: null,
  feedbackTimer: null,
  lastTickSec: -1,      // tracks tick milestones during hold-arc confirmation
};

// ── Audio ─────────────────────────────────────────────────────────────────────

const audio = new AudioFeedback();

// ── DOM refs ──────────────────────────────────────────────────────────────────

let video, videoCanvas, overlayCanvas, videoCtx, overlayCtx;
let gestureEmoji, gestureName, progressFill, qNum, qTotal;
let scoreDisplay, questionCard, qSubject, qVisual, qText, qOptions, qHint;
let feedbackOverlay, feedbackIcon, feedbackText, feedbackDetail;
let arcFill;
let learnerPicker = null;
let recorder = null;   // HO.Learning.Recorder for the current game (REQ-005)

// ── WebSocket + webcam ────────────────────────────────────────────────────────

let socket = null;
let stream = null;
let animFrame = null;

// ── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  // Cache DOM
  video          = document.getElementById('video');
  videoCanvas    = document.getElementById('video-canvas');
  overlayCanvas  = document.getElementById('overlay-canvas');
  videoCtx       = videoCanvas.getContext('2d');
  overlayCtx     = overlayCanvas.getContext('2d');
  gestureEmoji   = document.getElementById('gesture-emoji');
  gestureName    = document.getElementById('gesture-name');
  progressFill   = document.getElementById('progress-fill');
  qNum           = document.getElementById('q-num');
  qTotal         = document.getElementById('q-total');
  scoreDisplay   = document.getElementById('score-display');
  questionCard   = document.getElementById('question-card');
  qSubject       = document.getElementById('q-subject');
  qVisual        = document.getElementById('q-visual');
  qText          = document.getElementById('q-text');
  qOptions       = document.getElementById('q-options');
  qHint          = document.getElementById('q-hint');
  feedbackOverlay = document.getElementById('feedback-overlay');
  feedbackIcon   = document.getElementById('feedback-icon');
  feedbackText   = document.getElementById('feedback-text');
  feedbackDetail = document.getElementById('feedback-detail');
  arcFill        = document.getElementById('arc-fill');

  // Initialise SVG arc (empty ring at start)
  arcFill.style.strokeDasharray  = CIRCUMFERENCE;
  arcFill.style.strokeDashoffset = CIRCUMFERENCE;

  // Set dynamic total
  if (qTotal) qTotal.textContent = QUESTIONS.length;

  // Button listeners
  document.getElementById('btn-start').addEventListener('click', startGame);
  document.getElementById('btn-restart').addEventListener('click', restartGame);
  document.getElementById('btn-history').addEventListener('click', toggleHistory);
  learnerPicker = HO.Learning.LearnerPicker(document.getElementById('ge-learner'));

  // Mute button
  const btnMute = document.getElementById('btn-mute-audio');
  if (btnMute) {
    btnMute.textContent = audio.isMuted() ? '🔇' : '🔊';
    btnMute.addEventListener('click', () => {
      if (audio.isMuted()) { audio.unmute(); btnMute.textContent = '🔊'; }
      else                 { audio.mute();   btnMute.textContent = '🔇'; }
    });
  }
});

// ── State management ──────────────────────────────────────────────────────────

function showState(id) {
  document.querySelectorAll('.game-state').forEach(el => el.classList.remove('active'));
  document.getElementById(`state-${id}`).classList.add('active');

  // Lock/unlock body scroll
  document.body.style.overflow = id === 'game' ? 'hidden' : '';
}

// ── Start / Restart ───────────────────────────────────────────────────────────

function startGame() {
  // Clear any pending timers
  if (GAME.feedbackTimer) { clearTimeout(GAME.feedbackTimer); GAME.feedbackTimer = null; }
  if (GAME.readingTimer)  { clearTimeout(GAME.readingTimer);  GAME.readingTimer  = null; }

  // Reset game state
  GAME.state         = 'idle';
  GAME.qIndex        = 0;
  GAME.score         = 0;
  GAME.correctCount  = 0;
  GAME.results       = [];
  GAME.holdStart     = null;
  GAME.currentAnswer = null;
  GAME.startedAt     = Date.now();

  // Save the game for this learner (best effort, never blocks the quiz).
  const name = learnerPicker ? learnerPicker.value() : '';
  recorder = null;
  if (name) {
    recorder = new HO.Learning.Recorder('gestiedu', 'quiz');
    recorder.start(name);
  }

  // Reset score display
  if (scoreDisplay) scoreDisplay.textContent = '0';

  // Reset arc
  updateHoldArc(0);

  // Reset gesture display
  updateGestureDisplay(null);

  // Hide feedback overlay
  hideFeedback();

  showState('game');
  startCamera();
  loadQuestion(0);
}

function restartGame() {
  stopCamera();
  startGame();
}

// ── Camera ────────────────────────────────────────────────────────────────────

async function startCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, facingMode: 'user' },
    });
    video.srcObject = stream;

    await new Promise(resolve => {
      video.addEventListener('loadedmetadata', resolve, { once: true });
    });

    const w = video.videoWidth  || 640;
    const h = video.videoHeight || 480;

    videoCanvas.width    = w;
    videoCanvas.height   = h;
    overlayCanvas.width  = w;
    overlayCanvas.height = h;

    connectWS();
    startLoop();
  } catch (err) {
    showCameraError(HO.cannotSee(err));
  }
}

function stopCamera() {
  if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
  if (stream)    { stream.getTracks().forEach(t => t.stop()); stream = null; }
  if (socket)    { socket.close(); socket = null; }

  // Clear canvases
  if (videoCtx)   videoCtx.clearRect(0, 0, videoCanvas.width, videoCanvas.height);
  if (overlayCtx) overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
}

/** Nobody can see the hands: say why, with the focus on the way out. */
function showCameraError(why) {
  stopCamera();
  // Remove any existing overlay
  const existing = document.getElementById('camera-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'camera-overlay';
  overlay.className = 'camera-overlay';
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-labelledby', 'camera-title');
  overlay.setAttribute('aria-describedby', 'camera-text');
  overlay.innerHTML = `
    <div class="camera-card">
      <span class="camera-icon">📷</span>
      <h3 id="camera-title">${why.title}</h3>
      <p id="camera-text">${why.text}</p>
      <button class="btn-cam-ok" id="btn-cam-dismiss">Volver al inicio</button>
    </div>`;
  document.body.appendChild(overlay);

  const back = document.getElementById('btn-cam-dismiss');
  back.addEventListener('click', () => {
    overlay.remove();
    showState('idle');
    document.getElementById('btn-start').focus();
  });
  back.focus();
}

// ── WebSocket ─────────────────────────────────────────────────────────────────

function updateConnBadge(status) {
  const el = document.getElementById('ge-connection');
  if (!el) return;
  const map = {
    disconnected: ['⚫ Desconectado', 'ge-conn-disconnected'],
    connecting:   ['🟡 Conectando…',  'ge-conn-connecting'],
    connected:    ['🟢 Conectado',    'ge-conn-connected'],
  };
  const [text, cls] = map[status] || map.disconnected;
  el.className   = 'ge-conn-badge ' + cls;
  el.textContent = text;
}

function connectWS() {
  let seen = false; // in this game: if the server drops later, the quiz waits for it
  socket = HO.createHandSource({
    onResult: handleResult,
    onStatus: (status) => {
      updateConnBadge(status);
      if (status === 'connected') seen = true;
      if (status === 'disconnected' && !seen && !HO.askingToSendVideo()) return showCameraError(HO.cannotSee());
      if (status === 'connected' && !GAME.results.length) GAME.startedAt = Date.now(); // the wait for the engine or for the permission is not play time
      if (status !== 'connected' && (GAME.state === 'detecting' || GAME.state === 'confirming')) {
        resetHold();
        updateGestureDisplay(null);
      }
    },
  });
  socket.connect();
}

// ── Render loop ───────────────────────────────────────────────────────────────

function startLoop() {
  function loop() {
    animFrame = requestAnimationFrame(loop);

    if (!stream || video.readyState < 2) return;

    HO.drawMirroredVideo(videoCtx, video, videoCanvas.width, videoCanvas.height);

    // Send frame to backend when active
    const shouldSend = (
      GAME.state === 'reading' ||
      GAME.state === 'detecting' ||
      GAME.state === 'confirming'
    );

    if (shouldSend && socket) socket.sendFrame(videoCanvas, 0.6);
  }

  loop();
}

// ── WebSocket message handler ─────────────────────────────────────────────────

function handleResult(data) {
  // Only act on messages during detecting / confirming phases
  if (GAME.state !== 'detecting' && GAME.state !== 'confirming') return;

  // Drop low-confidence hands (face/forearm false positives).
  const hands = (data.hands ?? []).filter(
    (h) => typeof h.confidence !== 'number' || h.confidence >= MIN_CONFIDENCE
  );

  // Draw skeleton overlay on every detected hand
  drawSkeletonOverlay(hands);

  if (hands.length === 0) {
    resetHold();
    updateGestureDisplay(null);
    if (GAME.state === 'confirming') GAME.state = 'detecting';
    return;
  }

  const hand   = hands[0];
  const answer = extractAnswer(hand.gesture, hand.finger_count);

  updateGestureDisplay(answer);

  const q     = QUESTIONS[GAME.qIndex];
  const valid = answer !== null && isAnswerValidForQuestion(answer, q);

  if (!valid) {
    resetHold();
    if (GAME.state === 'confirming') GAME.state = 'detecting';
    return;
  }

  // If the held answer changed, restart the hold
  if (GAME.currentAnswer !== null && GAME.currentAnswer.value !== answer.value) {
    resetHold();
  }

  // Start or continue hold
  if (GAME.holdStart === null) {
    GAME.holdStart     = Date.now();
    GAME.currentAnswer = answer;
    GAME.state         = 'confirming';
  }

  const elapsed  = Date.now() - GAME.holdStart;
  const progress = Math.min(elapsed / HOLD_DURATION, 1);
  updateHoldArc(progress);

  // Play a tick every ~600 ms during hold to signal progress
  const tickStep = Math.floor(elapsed / 600);
  if (tickStep > GAME.lastTickSec) {
    GAME.lastTickSec = tickStep;
    audio.play('tick');
  }

  if (progress >= 1) {
    submitAnswer(answer);
  }
}

// ── Answer logic ──────────────────────────────────────────────────────────────

/**
 * Map a gesture + fingerCount to an answer object.
 * Returns { value, label, emoji } or null.
 */
function extractAnswer(gesture, fingerCount) {
  if (gesture === 'thumbs_up') {
    return { value: true,  label: 'VERDADERO', emoji: '👍' };
  }
  if (gesture === 'fist') {
    return { value: false, label: 'FALSO',     emoji: '✊' };
  }
  if (fingerCount >= 1 && fingerCount <= 5) {
    return {
      value: fingerCount,
      label: `${fingerCount} dedo${fingerCount > 1 ? 's' : ''}`,
      emoji: FINGER_EMOJI[fingerCount],
    };
  }
  return null;
}

/**
 * Check whether an extracted answer matches what the current question expects.
 */
function isAnswerValidForQuestion(answer, question) {
  switch (question.type) {
    case 'counting':
      return typeof answer.value === 'number' && answer.value === question.answer;
    case 'truefalse':
      return typeof answer.value === 'boolean' && answer.value === question.answer;
    case 'choice':
      return typeof answer.value === 'number' && answer.value === question.answer;
    default:
      return false;
  }
}

/** Return the emoji representing the correct answer for a question. */
function getExpectedEmoji(question) {
  switch (question.type) {
    case 'counting':  return FINGER_EMOJI[question.answer] ?? String(question.answer);
    case 'truefalse': return question.answer ? '👍' : '✊';
    case 'choice':    return FINGER_EMOJI[question.answer] ?? String(question.answer);
    default:          return '❓';
  }
}

// ── Question loading ──────────────────────────────────────────────────────────

function loadQuestion(index) {
  const q = QUESTIONS[index];

  // Progress bar
  const pct = (index / QUESTIONS.length) * 100;
  progressFill.style.width = `${pct}%`;
  qNum.textContent          = index + 1;

  // Subject tag
  qSubject.textContent = `${q.emoji} ${q.subject}`;

  // Visual (counting questions only)
  if (q.visual) {
    qVisual.textContent    = q.visual;
    qVisual.style.display  = 'block';
  } else {
    qVisual.textContent    = '';
    qVisual.style.display  = 'none';
  }

  // Question text
  qText.textContent = q.text;

  // Options (choice questions only)
  if (q.type === 'choice' && q.options) {
    let html = '<div class="choice-options">';
    q.options.forEach((opt, i) => {
      const num   = i + 1;
      const emoji = FINGER_EMOJI[num] ?? String(num);
      html += `
        <div class="choice-option">
          <span class="finger-num">${num}</span>
          <span>${handOf(emoji)} ${opt}</span>
        </div>`;
    });
    html += '</div>';
    qOptions.innerHTML = html;
  } else {
    qOptions.innerHTML = '';
  }

  // Hint
  qHint.innerHTML = HO.handText(q.hint);

  // Slide-in animation
  questionCard.style.animation = 'none';
  questionCard.offsetHeight; // force reflow
  questionCard.style.animation = 'slideIn 0.4s ease';

  // Reading delay before gesture detection starts
  GAME.state = 'reading';
  if (GAME.readingTimer) clearTimeout(GAME.readingTimer);
  GAME.readingTimer = setTimeout(() => {
    if (GAME.state === 'reading') GAME.state = 'detecting';
  }, READING_DELAY);
}

// ── Submit + Feedback ─────────────────────────────────────────────────────────

function submitAnswer(answer) {
  // Guard: prevent double-submit
  if (GAME.state === 'feedback' || GAME.state === 'results') return;

  GAME.state = 'feedback';
  resetHold();

  const q       = QUESTIONS[GAME.qIndex];
  const correct = isAnswerValidForQuestion(answer, q);

  if (correct) {
    GAME.score++;
    GAME.correctCount++;
  }

  GAME.results.push({
    correct,
    gestureUsed: answer.emoji,
    expected:    getExpectedEmoji(q),
    question:    q.text,
    subject:     q.subject,
    type:        q.type,
  });

  // Update live score
  scoreDisplay.textContent = GAME.score;

  audio.play(correct ? 'ding' : 'buzz');
  showFeedback(correct, answer, q);

  if (GAME.feedbackTimer) clearTimeout(GAME.feedbackTimer);
  GAME.feedbackTimer = setTimeout(nextQuestion, FEEDBACK_DURATION);
}

function showFeedback(correct, answer, question) {
  feedbackOverlay.classList.remove('correct', 'incorrect', 'show');
  feedbackOverlay.classList.add(correct ? 'correct' : 'incorrect');

  feedbackIcon.textContent = correct ? '✅' : '❌';
  feedbackText.textContent = correct ? '¡Correcto! 🎉' : '¡Casi! 💪';

  if (!correct) {
    const expected = getExpectedEmoji(question);
    const said = question.type === 'truefalse' ? (question.answer ? 'Verdadero' : 'Falso') : String(question.answer);
    feedbackDetail.innerHTML = `La respuesta era: ${handOf(expected)} ${said}`;
  } else {
    feedbackDetail.textContent = '';
  }

  // Force reflow so transition triggers
  feedbackOverlay.offsetHeight;
  feedbackOverlay.classList.add('show');
}

function hideFeedback() {
  feedbackOverlay.classList.remove('show', 'correct', 'incorrect');
}

function nextQuestion() {
  hideFeedback();
  resetHold();

  GAME.qIndex++;

  if (GAME.qIndex >= QUESTIONS.length) {
    showResults();
  } else {
    loadQuestion(GAME.qIndex);
  }
}

// ── Results ───────────────────────────────────────────────────────────────────

function showResults() {
  stopCamera();
  audio.play('fanfare');
  showState('results');

  const total   = QUESTIONS.length;
  const correct = GAME.correctCount;

  document.getElementById('results-score').textContent = `${correct} / ${total}`;

  // Grade
  let grade, gradeClass, trophy;
  if (correct >= 9) {
    grade = 'A 🌟'; gradeClass = 'grade-a'; trophy = '🏆';
  } else if (correct >= 7) {
    grade = 'B 🎉'; gradeClass = 'grade-b'; trophy = '🎉';
  } else if (correct >= 5) {
    grade = 'C 👍'; gradeClass = 'grade-c'; trophy = '👍';
  } else {
    grade = 'D 💪'; gradeClass = 'grade-d'; trophy = '💪';
  }

  document.getElementById('results-trophy').textContent = trophy;
  const gradeBadge = document.getElementById('grade-badge');
  gradeBadge.textContent = grade;
  gradeBadge.className   = `grade-badge ${gradeClass}`;

  // Fill progress bar to 100 %
  progressFill.style.width = '100%';

  // Answers grid
  let gridHtml = '';
  GAME.results.forEach((r, i) => {
    const title = r.correct
      ? `Q${i + 1}: ✓`
      : `Q${i + 1}: mostraste ${r.gestureUsed}, esperado ${r.expected}`;
    gridHtml += `<div class="answer-dot ${r.correct ? 'ok' : 'fail'}" title="${title}">
      ${r.correct ? '✓' : '✗'}
    </div>`;
  });
  document.getElementById('answers-grid').innerHTML = gridHtml;
  saveResult(correct, total, grade);
}

// ── Saved results (REQ-005) ───────────────────────────────────────────────────

async function saveResult(correct, total, grade) {
  const status  = document.getElementById('ge-save');
  const btnHist = document.getElementById('btn-history');
  document.getElementById('ge-history').hidden = true;
  btnHist.hidden = true;
  if (!recorder) {
    status.className = 'ho-save';
    status.textContent = 'Escribe tu nombre antes de comenzar para guardar tus resultados.';
    return;
  }
  status.className = 'ho-save';
  status.textContent = 'Guardando tu resultado…';
  const res = await recorder.finish({
    score: correct, max_score: total,
    details: {
      grade: grade.split(' ')[0],
      duration_s: Math.round((Date.now() - GAME.startedAt) / 1000),
      answers: GAME.results.map((r, i) => ({
        n: i + 1, subject: r.subject, type: r.type, question: r.question,
        expected: r.expected, given: r.gestureUsed, correct: r.correct,
      })),
    },
  });
  if (res.saved) {
    status.className = 'ho-save ok';
    status.textContent = `Resultado guardado para ${res.learner.name}.`;
    btnHist.hidden = false;
  } else {
    status.className = 'ho-save warn';
    status.textContent = 'No se pudo guardar el resultado' + (res.error ? `: ${res.error.message}` : '.');
  }
}

async function toggleHistory() {
  const table = document.getElementById('ge-history');
  if (!table.hidden) { table.hidden = true; return; }
  if (!recorder || !recorder.learner) return;
  try {
    await HO.Learning.showHistory(table, recorder.learner, 'gestiedu');
  } catch (err) {
    document.getElementById('ge-save').textContent = 'No se pudo cargar el historial: ' + err.message;
  }
}

// ── Hold arc ──────────────────────────────────────────────────────────────────

function updateHoldArc(progress) {
  arcFill.style.strokeDashoffset = CIRCUMFERENCE * (1 - progress);
}

function resetHold() {
  GAME.holdStart     = null;
  GAME.currentAnswer = null;
  GAME.lastTickSec   = -1;
  updateHoldArc(0);
}

// ── Gesture display ───────────────────────────────────────────────────────────

function updateGestureDisplay(answer) {
  const shown = answer?.emoji ?? '🤔';
  if (gestureEmoji.dataset.shown !== shown) { gestureEmoji.dataset.shown = shown; gestureEmoji.innerHTML = handOf(shown); }
  gestureName.textContent  = answer?.label  ?? 'Sin gesto detectado';
}

// ── Skeleton overlay ──────────────────────────────────────────────────────────

function drawSkeletonOverlay(hands) {
  const w = overlayCanvas.width;
  const h = overlayCanvas.height;
  overlayCtx.clearRect(0, 0, w, h);
  for (const hand of hands) {
    HO.drawSkeleton(overlayCtx, hand.landmarks, w, h);
  }
}
