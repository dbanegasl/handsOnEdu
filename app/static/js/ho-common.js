/**
 * HandsOnEdu — shared frontend library (REQ-014)
 *
 * Single source for the WebSocket plumbing, hand-skeleton drawing, mirrored
 * video draw, gesture labels and signal filters that every module used to
 * duplicate. Exposed as `window.HO`. Load before any module script:
 *   <script src="/static/js/ho-common.js"></script>
 */
(function (global) {
  'use strict';

  // ── Hand topology ───────────────────────────────────────────────────────────
  const HAND_CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],          // thumb
    [0, 5], [5, 6], [6, 7], [7, 8],          // index
    [0, 9], [9, 10], [10, 11], [11, 12],     // middle
    [0, 13], [13, 14], [14, 15], [15, 16],   // ring
    [0, 17], [17, 18], [18, 19], [19, 20],   // pinky
    [5, 9], [9, 13], [13, 17],               // palm cross
  ];
  const FINGERTIPS = [4, 8, 12, 16, 20];

  // ── Spanish gesture labels (badges / UI) ────────────────────────────────────
  const GESTURE_EMOJI = {
    fist: '✊', open_hand: '🖐️', pointing: '☝️', peace: '✌️',
    thumbs_up: '👍', shaka: '🤙', i_love_you: '🤟', ok: '👌',
  };
  const GESTURE_LABELS_ES = {
    fist: 'Puño ✊',
    open_hand: 'Mano abierta 🖐️',
    pointing: 'Señalando ☝️',
    peace: 'Paz ✌️',
    thumbs_up: 'Pulgar arriba 👍',
    shaka: 'Shaka 🤙',
    i_love_you: 'Te amo 🤟',
    ok: 'OK 👌',
  };

  // ── Pictures of a hand instead of hand emojis (static/hand3d, scripts/hand3d) ─
  const GESTURE_HAND = {
    fist: 'fist', open_hand: 'five', pointing: 'one', peace: 'two', thumbs_up: 'thumbs-up', shaka: 'call', i_love_you: 'ily', ok: 'ok',
    '1_fingers': 'one', '2_fingers': 'two', '3_fingers': 'three', '4_fingers': 'four', '5_fingers': 'five',
  };
  /** <img> of a hand. Decorative by default: the text next to it says the same; `alt` when it stands alone. */
  function handIcon(name, alt) {
    return '<img class="ho-hand" src="/static/hand3d/icon-' + name + '.webp" alt="' + (alt || '') + '" width="24" height="24">';
  }
  /** Text of our own (never from a person) with {three}, {fist}… replaced by their pictures. */
  function handText(text) {
    return text.replace(/\{([a-z-]+)\}/g, (_, name) => handIcon(name));
  }
  /** gestureLabel() without its emoji, to go beside a picture. */
  function gestureName(gesture) {
    if (gesture === 'i_love_you') return 'Te amo (seña de Estados Unidos)';
    return gestureLabel(gesture).replace(/\s*[^\p{L}\p{N}\s—]+$/u, '');
  }

  /** Human-readable Spanish label for a gesture string. */
  function gestureLabel(gesture) {
    if (!gesture) return '—';
    if (GESTURE_LABELS_ES[gesture]) return GESTURE_LABELS_ES[gesture];
    // Fallthrough "N_fingers" → "N dedos".
    return gesture.replace(/_fingers$/, ' dedos').replace(/_/g, ' ');
  }

  // ── Drawing helpers ─────────────────────────────────────────────────────────

  /** Draw the mirrored (selfie) video frame onto a canvas context. */
  function drawMirroredVideo(ctx, video, w, h) {
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, w, h);
    ctx.restore();
  }

  /**
   * Draw a hand skeleton. `landmarks` are normalized; coordinates already match
   * the mirrored canvas because the mirrored frame is what we send to the
   * backend, so x is not flipped again here.
   */
  function drawSkeleton(ctx, landmarks, w, h, opts) {
    if (!landmarks || landmarks.length < 21) return;
    const o = opts || {};
    const lineColor = o.lineColor || 'rgba(0, 255, 136, 0.7)';
    const lineWidth = o.lineWidth || 2;
    const tipColor = o.tipColor || '#00cfff';
    const tipRadius = o.tipRadius || 7;
    const dotColor = o.dotColor || '#ef4444';
    const dotRadius = o.dotRadius || 4;
    const px = (lm) => lm.x * w;
    const py = (lm) => lm.y * h;

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = lineWidth;
    for (let i = 0; i < HAND_CONNECTIONS.length; i++) {
      const a = landmarks[HAND_CONNECTIONS[i][0]];
      const b = landmarks[HAND_CONNECTIONS[i][1]];
      ctx.beginPath();
      ctx.moveTo(px(a), py(a));
      ctx.lineTo(px(b), py(b));
      ctx.stroke();
    }
    for (let i = 0; i < landmarks.length; i++) {
      const isTip = FINGERTIPS.includes(i);
      ctx.beginPath();
      ctx.arc(px(landmarks[i]), py(landmarks[i]), isTip ? tipRadius : dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = isTip ? tipColor : dotColor;
      ctx.fill();
      if (o.showIndices) {
        ctx.fillStyle = '#ffffff';
        ctx.font = '9px system-ui';
        ctx.fillText(String(i), px(landmarks[i]) + 5, py(landmarks[i]) - 4);
      }
    }
  }

  // ── Permission to send the camera ───────────────────────────────────────────
  //
  // Hands are recognised in the browser. One that cannot do it needs the server
  // to look at the camera's frames, and that is for the person to decide: none
  // is sent before they say yes. A yes lasts until they leave the page.

  const ASK_BOX = 'display:block;position:fixed;inset:0;z-index:2147483647;box-sizing:border-box;margin:auto;' +
    'width:min(31rem,calc(100% - 2rem));height:fit-content;max-height:calc(100% - 2rem);overflow:auto;padding:1.5rem;' +
    'border:3px solid #15172b;border-radius:16px;background:#fff;color:#15172b;color-scheme:light;text-align:left;' +
    'font-family:system-ui,sans-serif;font-size:1.0625rem;line-height:1.5;box-shadow:0 0 0 100vmax rgba(10,12,24,.72);';
  const ASK_BUTTON = 'flex:1 1 11rem;min-height:3rem;padding:.6rem 1rem;border:2px solid #183390;border-radius:10px;' +
    'font-family:inherit;font-size:1rem;font-weight:700;cursor:pointer;';

  let _maySend = false;
  let _question = null; // { answer: Promise<boolean>, settle(yes) } while it is on screen

  function askToSendVideo() {
    if (_maySend) return Promise.resolve(true);
    if (_question) return _question.answer;

    const make = function (tag, text, css) {
      const el = document.createElement(tag);
      el.textContent = text;
      el.style.cssText = css;
      return el;
    };
    const dialog = make('dialog', '', ASK_BOX);
    const title = make('h2', '¿Enviar la imagen de tu cámara?', 'margin:0 0 .6rem;font-size:1.35rem;line-height:1.25;color:inherit;');
    const text = make('p', 'Este navegador no está reconociendo tus manos. El servidor de HandsOnEdu puede hacerlo si recibe la imagen ' +
      'de tu cámara: la analiza mientras dura la actividad y no la guarda. Si no la envías, la actividad no verá tus manos.',
      'margin:0;color:inherit;');
    const row = make('div', '', 'display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1.25rem;');
    const no = make('button', 'No enviar', ASK_BUTTON + 'background:#fff;color:#183390;');
    const yes = make('button', 'Enviar la imagen', ASK_BUTTON + 'background:#183390;color:#fff;');
    title.id = 'ho-ask-title';
    text.id = 'ho-ask-text';
    dialog.id = 'ho-ask';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-labelledby', title.id);
    dialog.setAttribute('aria-describedby', text.id);
    no.type = yes.type = 'button';
    row.append(no, yes); // the safe answer gets the focus
    dialog.append(title, text, row);
    document.body.append(dialog);

    const question = {};
    question.answer = new Promise(function (resolve) {
      question.settle = function (allowed) {
        if (_question !== question) return;
        _question = null;
        _maySend = allowed;
        if (dialog.open && dialog.close) dialog.close(); // gives the focus back
        dialog.remove();
        resolve(allowed);
      };
    });
    no.addEventListener('click', function () { question.settle(false); });
    yes.addEventListener('click', function () { question.settle(true); });
    dialog.addEventListener('close', function () { question.settle(false); }); // Esc
    _question = question;
    if (dialog.showModal) {
      dialog.showModal();
    } else { // browsers from before 2022
      dialog.setAttribute('open', '');
      no.focus();
    }
    return question.answer;
  }

  /** While the question is on screen, a game must not count the time. */
  const askingToSendVideo = function () { return !!_question; };

  /**
   * What to tell a person whose hands cannot be seen. `err`: what getUserMedia() failed with;
   * without it the camera works, but neither this browser nor the server is recognising them.
   */
  function cannotSee(err) {
    if (!err) {
      return { title: 'No podemos ver tus manos', text: 'Este navegador necesita ayuda del servidor para reconocerlas, y el servidor no recibe la imagen de tu cámara: ' +
        'no la enviaste o no hay conexión.' };
    }
    return { title: 'No podemos usar la cámara',
      text: !navigator.mediaDevices ? 'El navegador solo la permite en una dirección segura, que empieza por https.'
        : err.name === 'NotAllowedError' ? 'El navegador no tiene permiso para usarla. Actívalo en el icono que está junto a la dirección de la página.'
          : err.name === 'NotFoundError' ? 'No se encontró una cámara en este equipo.'
            : 'Quizás otro programa la está usando.' };
  }

  // ── HandSocket: managed WebSocket to /ws/analyze ────────────────────────────
  //
  // Handles the person's permission, URL building, the ping-pong `processing` backpressure flag, JSON
  // shape validation, and uniform auto-reconnect with backoff. Replaces the
  // five hand-rolled connectWS() variants (only two of which reconnected).

  function HandSocket(options) {
    options = options || {};
    this._onResult = options.onResult || function () {};
    this._onStatus = options.onStatus || function () {};
    this._url = (location.protocol === 'https:' ? 'wss' : 'ws') + '://' + location.host + '/ws/analyze';
    this._ws = null;
    this._processing = false;
    this._closing = false;
    this._asking = false;
    this._reconnectMs = 1000;
    this._reconnectTimer = null;
  }

  HandSocket.prototype.connect = function () {
    this._closing = false;
    this._open();
  };

  HandSocket.prototype._open = function () {
    this._onStatus('connecting');
    let ws;
    try {
      ws = new WebSocket(this._url);
    } catch (_) {
      this._scheduleReconnect();
      return;
    }
    const self = this;

    // The question comes once the server answers: some installs keep this service closed.
    ws.onopen = function () {
      self._reconnectMs = 1000;
      self._processing = false;
      self._asking = true;
      askToSendVideo().then(function (allowed) {
        self._asking = false;
        if (self._closing) return;
        if (!allowed) self.close();
        if (!allowed || self._ws === ws) self._onStatus(allowed ? 'connected' : 'disconnected');
      });
    };
    ws.onclose = function () {
      self._ws = null;
      self._processing = false;
      self._onStatus('disconnected');
      if (!self._closing) self._scheduleReconnect();
    };
    ws.onerror = function () {
      // onclose fires next and handles reconnect.
    };
    ws.onmessage = function (evt) {
      self._processing = false;
      let data;
      try {
        data = JSON.parse(evt.data);
      } catch (_) {
        return;
      }
      if (!data || !Array.isArray(data.hands)) return;
      self._onResult(data);
    };

    this._ws = ws;
  };

  HandSocket.prototype._scheduleReconnect = function () {
    if (this._closing || this._reconnectTimer) return;
    const self = this;
    this._reconnectTimer = setTimeout(function () {
      self._reconnectTimer = null;
      if (!self._closing) self._open();
    }, this._reconnectMs);
    this._reconnectMs = Math.min(this._reconnectMs * 2, 5000);
  };

  HandSocket.prototype.isOpen = function () {
    return _maySend && !!this._ws && this._ws.readyState === WebSocket.OPEN;
  };

  HandSocket.prototype.isBusy = function () {
    return this._processing;
  };

  /**
   * Encode the canvas as a JPEG and send it, unless a response is still pending
   * (backpressure) or the socket is not open. Returns true if a frame was sent.
   */
  HandSocket.prototype.sendFrame = function (canvas, quality) {
    if (this._processing || !this.isOpen()) return false;
    this._processing = true;
    const b64 = canvas.toDataURL('image/jpeg', quality == null ? 0.6 : quality).split(',')[1];
    try {
      this._ws.send(JSON.stringify({ frame: b64 }));
    } catch (_) {
      this._processing = false;
      return false;
    }
    return true;
  };

  HandSocket.prototype.close = function () {
    this._closing = true;
    if (this._asking && _question) _question.settle(false);
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._ws) {
      this._ws.onclose = null;
      this._ws.onmessage = null;
      try { this._ws.close(); } catch (_) {}
      this._ws = null;
    }
    this._processing = false;
  };

  // ── GestureStabilizer: client-side majority vote over N frames ──────────────
  function GestureStabilizer(n, minVotes) {
    this._n = n || 4;
    this._minVotes = minVotes || 3;
    this._buf = [];
    this._last = null;
  }
  GestureStabilizer.prototype.push = function (gesture) {
    this._buf.push(gesture);
    if (this._buf.length > this._n) this._buf.shift();
    const counts = {};
    let top = this._buf[0], topN = 0;
    for (let i = 0; i < this._buf.length; i++) {
      const g = this._buf[i];
      counts[g] = (counts[g] || 0) + 1;
      if (counts[g] > topN) { topN = counts[g]; top = g; }
    }
    if (topN >= this._minVotes) this._last = top;
    return this._last == null ? top : this._last;
  };
  GestureStabilizer.prototype.reset = function () {
    this._buf = [];
    this._last = null;
  };

  // ── OneEuro: low-jitter, low-lag adaptive filter (for cursor smoothing) ─────
  function _LowPass() { this._init = false; this._y = 0; }
  _LowPass.prototype.filter = function (x, alpha) {
    if (!this._init) { this._y = x; this._init = true; }
    else { this._y = alpha * x + (1 - alpha) * this._y; }
    return this._y;
  };

  function OneEuro(opts) {
    opts = opts || {};
    this._minCutoff = opts.minCutoff == null ? 1.2 : opts.minCutoff;
    this._beta = opts.beta == null ? 0.01 : opts.beta;
    this._dCutoff = opts.dCutoff == null ? 1.0 : opts.dCutoff;
    this._x = new _LowPass();
    this._dx = new _LowPass();
    this._lastX = 0;
    this._hasLast = false;
  }
  OneEuro.prototype._alpha = function (cutoff, dt) {
    const tau = 1.0 / (2 * Math.PI * cutoff);
    return 1.0 / (1.0 + tau / dt);
  };
  OneEuro.prototype.filter = function (x, dt) {
    if (!dt || dt <= 0) dt = 1 / 30;
    const dx = this._hasLast ? (x - this._lastX) / dt : 0;
    this._hasLast = true;
    this._lastX = x;
    const edx = this._dx.filter(dx, this._alpha(this._dCutoff, dt));
    const cutoff = this._minCutoff + this._beta * Math.abs(edx);
    return this._x.filter(x, this._alpha(cutoff, dt));
  };
  OneEuro.prototype.reset = function () {
    this._x = new _LowPass();
    this._dx = new _LowPass();
    this._hasLast = false;
  };

  global.HO = {
    HAND_CONNECTIONS: HAND_CONNECTIONS,
    FINGERTIPS: FINGERTIPS,
    GESTURE_EMOJI: GESTURE_EMOJI,
    GESTURE_LABELS_ES: GESTURE_LABELS_ES,
    gestureLabel: gestureLabel,
    gestureName: gestureName,
    GESTURE_HAND: GESTURE_HAND,
    handIcon: handIcon,
    handText: handText,
    drawMirroredVideo: drawMirroredVideo,
    drawSkeleton: drawSkeleton,
    HandSocket: HandSocket,
    askingToSendVideo: askingToSendVideo,
    cannotSee: cannotSee,
    GestureStabilizer: GestureStabilizer,
    OneEuro: OneEuro,
  };
})(window);
