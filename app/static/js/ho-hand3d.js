/**
 * HandsOnEdu — the 3D hand, in any box (prototype)
 *
 * Draws the landing page's hand inside an element: a posture, a turn, right or
 * left, the 21 points and painted fingers. The engine is the landing page's
 * (landing-hand.js, landing-scene.js, hand.bin); it is downloaded the first
 * time somebody asks for the hand, never before.
 *
 *   const box = HO.Hand3D.create(element, { quiet: false });
 *   box.show({ sign: 'a', yaw: 0, side: 'right', points: false });
 *   box.fix({ keys: ['index'], shape: sign.handshape });   // paint the finger to correct
 *   const p = HO.Hand3D.panel(element, options);           // the same, with its controls (ho-hand3d.css)
 *
 * Truth first: `canShow(sign)` is false for whatever the catalog does not
 * describe. tests/js/ho-hand3d.test.cjs signs every demonstration in front of
 * the Aula's own recognizer, with both hands.
 */
(function (global) {
  'use strict';

  // ── Postures (same units as SPECS in landing-hand.js) ──────────────────────
  // Each one does what `description` and `hint` say in the catalog, seen from
  // every side: the recognizer only measures part of it. The test measures the
  // contacts (thumb on the fingers, tips together).

  const DOWN = { i: [2, 82, 100, 58], m: [0, 84, 102, 58], r: [-2, 82, 102, 58], p: [-6, 78, 98, 58] };
  const ON = { // where the thumb rests on a closed hand
    index: [31, 31, 11, 30, 73], middle: [32, 43, 25, 40, 68], ring: [39, 31, 0, 34, 55], little: [42, 18, -9, 39, 56],
  };
  const fist = (t, open) => Object.assign({ t: t }, DOWN, open);
  const SPECS = {
    a: fist([12, 4, -18, 30, 41]),
    b: { t: [50, 24, 16, 53, 63], i: [-11, 2, 3, 2], m: [-4, 2, 3, 2], r: [7, 2, 3, 2], p: [17, 2, 3, 2] },
    c: { t: [32, 42, 20, 9, 19], i: [0, 36, 52, 36], m: [0, 38, 54, 36], r: [0, 38, 54, 36], p: [0, 36, 52, 36] },
    d: { t: [39, 43, -2, 20, 45], i: [0, 2, 3, 2], m: [-3, 57, 62, 37], r: [-7, 45, 63, 41], p: [8, 46, 55, 38] },
    e: { t: [32, 14, 7, 44, 55], i: [-2, 38, 97, 43], m: [-1, 29, 94, 41], r: [0, 22, 89, 41], p: [5, 24, 86, 38] },
    f: { t: [31, 25, 1, 21, 25], i: [2, 50, 55, 34], m: [2, 6, 5, 3], r: [-4, 2, 3, 2], p: [-11, 2, 3, 2] },
    i: fist(ON.index, { p: [-4, 2, 3, 2] }),
    o: { t: [46, 35, 9, 5, 32], i: [-6, 58, 62, 37], m: [5, 47, 60, 37], r: [7, 43, 55, 35], p: [19, 45, 48, 29] },
    r: fist(ON.ring, { i: [-14, 14, 6, 4], m: [12, 0, 2, 2] }),
    s: fist(ON.index),
    u: fist(ON.ring, { i: [-4, 2, 3, 2], m: [4, 2, 3, 2] }),
    v: fist(ON.ring, { i: [11, 2, 3, 2], m: [-9, 2, 3, 2] }),
    w: { t: ON.little, i: [11, 2, 3, 2], m: [1, 2, 3, 2], r: [-9, 2, 3, 2], p: [-6, 72, 95, 58] },
    x: fist(ON.middle, { i: [2, 16, 86, 48] }),
    num_1: fist(ON.middle, { i: [0, 2, 3, 2] }),
    num_2: fist(ON.ring, { i: [7, 2, 3, 2], m: [-5, 2, 3, 2] }),
    num_4: { t: [53, 12, 11, 48, 63], i: [7, 2, 3, 2], m: [1, 2, 3, 2], r: [-3, 2, 3, 2], p: [-9, 2, 3, 2] },
    // Not signs of LSEC: gestures of GestiEdu and Testing Lab, for their pictures.
    fist: fist(ON.index),
    one: fist(ON.middle, { i: [0, 2, 3, 2] }),
    two: fist(ON.ring, { i: [7, 2, 3, 2], m: [-5, 2, 3, 2] }),
    three: { t: ON.little, i: [7, 2, 3, 2], m: [0, 2, 3, 2], r: [-5, 2, 3, 2], p: [-6, 72, 95, 58] },
    four: { t: [53, 12, 11, 48, 63], i: [7, 2, 3, 2], m: [1, 2, 3, 2], r: [-3, 2, 3, 2], p: [-9, 2, 3, 2] },
    ily: { t: [-4, 0, 0, 4, 2], i: [6, 2, 3, 2], m: DOWN.m, r: DOWN.r, p: [-12, 2, 3, 2] },
    thumbs_up: fist([-10, 10, 0, -8, -14]),
  };

  // Signs the hand demonstrates, by language. `rot`: how the sign is shown to
  // whoever looks at it (degrees; the palm of C and O looks sideways).
  const FRONT = [-4, 0, 0];
  const DEMOS = {
    lsec: {
      a: { rot: FRONT }, b: { rot: FRONT }, c: { rot: [-4, 75, 0] }, d: { rot: [-4, -38, 0] }, e: { rot: [-4, 8, 0] },
      f: { rot: [-4, -30, 0] }, i: { rot: [-4, 10, 0] }, l: { rot: FRONT }, o: { rot: [-2, 80, 0] }, r: { rot: FRONT }, s: { rot: FRONT },
      u: { rot: FRONT }, v: { rot: FRONT }, w: { rot: FRONT }, x: { rot: [-4, -50, 0] }, y: { rot: FRONT },
      num_1: { rot: FRONT }, num_2: { rot: FRONT }, num_4: { rot: FRONT }, num_5: { rot: FRONT },
    },
  };

  /** The hand can demonstrate this sign of the catalog: described there, still, and with a tested posture. */
  function canShow(sign, lang) {
    const list = DEMOS[lang || 'lsec'];
    return !!(list && sign && list[sign.id] && sign.kind === 'static' && sign.handshape);
  }

  // ── What the recognizer asks to correct (checks of ho-signs.js) ────────────

  const FINGER = { thumb: 0, index: 1, middle: 2, ring: 3, pinky: 4 };
  const FINGER_POINTS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];

  /** Fingers (0 thumb … 4 little finger) named by a check: 'index', 'touch:thumb_tip-index_tip', 'crossed'… */
  function fingersOf(key, shape) {
    const names = key === 'crossed' ? (shape && shape.crossed) || [] : key.replace(/^[a-z]+:/, '').split('-');
    return names.map((n) => FINGER[n.split('_')[0]]).filter((n) => n !== undefined);
  }

  /** A value that changes only after the new one has lasted `ms`: the camera's corrections flicker. */
  function Steady(ms) {
    this.ms = ms;
    this.value = this.next = '';
    this.since = 0;
  }
  Steady.prototype.update = function (value, t) {
    if (value === this.value) { this.next = value; return this.value; }
    if (value !== this.next) { this.next = value; this.since = t; }
    if (t - this.since >= this.ms) this.value = value;
    return this.value;
  };

  /**
   * Corrections that last. The camera's points tremble and the engine's answer
   * jumps between fingers: each one adds up the time it has been asked for,
   * shows after `ms` and goes away slowly (at the usual pace once the sign is right).
   */
  function Held(ms) {
    this.ms = ms;
    this.reset();
  }
  Held.prototype.reset = function () { this.sum = {}; this.keys = []; this.t = null; };
  /** keys asked for now; right: the sign is being accepted → keys to show */
  Held.prototype.update = function (keys, t, right) {
    const dt = this.t === null ? 0 : Math.min(200, t - this.t), down = right ? 1 : 0.4;
    this.t = t;
    keys.forEach((k) => { if (!(k in this.sum)) this.sum[k] = -dt; });
    Object.keys(this.sum).forEach((k) => {
      const now = keys.includes(k), sum = this.sum[k] = Math.min(this.ms, this.sum[k] + (now ? dt : -dt * down));
      if (sum >= this.ms && !this.keys.includes(k)) this.keys = this.keys.concat(k);
      if (sum <= 0 && !now) { delete this.sum[k]; this.keys = this.keys.filter((x) => x !== k); }
    });
    return this.keys;
  };

  /** Picture of a sign for whoever does not get the 3D scene: front, each side or back. */
  function still(id, yaw) {
    const d = ((Math.round(yaw || 0) % 360) + 360) % 360;
    const view = d < 40 || d > 320 ? '' : d <= 120 ? '-lado' : d < 240 ? '-detras' : '-otro-lado';
    return '/static/hand3d/sign-' + id + view + '.webp';
  }

  function yawText(deg) {
    const d = ((deg % 360) + 360) % 360;
    if (d < 20 || d > 340) return 'De frente';
    if (d > 160 && d < 200) return 'Por detrás';
    return 'Girada ' + Math.round(d > 180 ? d - 360 : d) + ' grados';
  }

  /** The hand is a mirror, like the camera: from behind that is not what you see looking at your own hand. */
  function mirrorText(deg) {
    return Math.abs(deg) > 90 ? 'Sigue siendo un espejo: en el dorso de tu mano, el pulgar te queda al otro lado.'
      : 'Como en un espejo: tu mano derecha está a la derecha.';
  }

  const SWING = { turn: 25, time: 2.8 }; // «Ver los lados»: further, C and O from the front look like an E
  const swingAt = (s) => SWING.turn * Math.sin((s / SWING.time) * 2 * Math.PI);

  const FINGER_NAMES = ['pulgar', 'índice', 'medio', 'anular', 'meñique'];
  /** What the paint means, in words: colour never speaks alone, and the pictures have none. */
  function markText(keys, shape) {
    const f = Array.from(new Set(keys.flatMap((k) => fingersOf(k, shape)))).sort();
    if (f.length) return 'Corrige: ' + f.map((n) => FINGER_NAMES[n]).join(' y ').replace('y í', 'e í');
    return keys.length ? 'Gira toda la mano' : '';
  }

  function posesFor(H) {
    const out = Object.assign({}, H.POSES);
    Object.keys(SPECS).forEach((k) => { out[k] = H.makePose(SPECS[k]); });
    return out;
  }

  const api = {
    SPECS: SPECS, DEMOS: DEMOS, FINGER_POINTS: FINGER_POINTS, canShow: canShow, fingersOf: fingersOf, Held: Held,
    Steady: Steady, still: still, yawText: yawText, mirrorText: mirrorText, SWING: SWING, markText: markText, posesFor: posesFor,
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ── Download, once per page ────────────────────────────────────────────────

  const script = (src) => new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = ok;
    s.onerror = () => no(new Error(src));
    document.head.append(s);
  });
  let engine = null;
  function load() {
    engine = engine || Promise.all([
      fetch('/static/landing/hand.bin').then((r) => { if (!r.ok) throw new Error('hand.bin ' + r.status); return r.arrayBuffer(); }),
      global.HO.LandingScene ? null : script('/static/js/landing-hand.js').then(() => script('/static/js/landing-scene.js')),
    ]).then(([bin]) => ({ bin: bin, H: global.HO.LandingHand, L: global.HO.LandingScene, poses: posesFor(global.HO.LandingHand) }));
    engine.catch(() => { engine = null; }); // allow a later retry
    return engine;
  }

  /** WebGL2 context, or null if the processor would do the drawing: MediaPipe needs it more. */
  function context(canvas, force) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true, stencil: false, failIfMajorPerformanceCaveat: !force });
    if (!gl || force) return gl;
    let name = String(gl.getParameter(gl.RENDERER)); // Firefox tells the real one here
    const info = /webkit/i.test(name) && gl.getExtension('WEBGL_debug_renderer_info');
    if (info) name = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
    if (!/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)) return gl;
    release(gl);
    return null;
  }
  function release(gl) {
    const lose = gl && gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
  }

  // ── The box ────────────────────────────────────────────────────────────────

  const SUN = { sun: [-0.62, 0.55, 0.56], sunTint: [1, 0.99, 0.97] };
  const LOOKS = {
    claro: { wall: '#F6F5F2', band: '#F6F5F2', plaster: '#EFECE4', shade: [0.86, 0.88, 0.96], relief: 0.8, soft: [0.5, 1] },
    'contraste-claro': { wall: '#FFFFFF', band: '#FFFFFF', shade: [1, 1, 1], relief: 0, flat: true, ink: '#000000', mark: '#D93A1E', outline: '#FFFFFF' },
    'contraste-oscuro': { wall: '#000000', band: '#000000', shade: [1, 1, 1], relief: 0, flat: true, ink: '#FFF04A', mark: '#7DE8FF', outline: '#000000' },
  };
  const INK = '#5B7BEA', MARK = '#F6B60D'; // añil with lime in it: the folds of a closed hand stay visible
  const FPS = 30; // enough for a posture, and half the work while the camera is on

  /**
   * options: quiet (nothing moves by itself), look, scale (most pixels per CSS px), force (draw without GPU, tests),
   * onTurn(yaw), onReady(live) — `live` is false when only the pictures are possible
   */
  function Box(host, options) {
    const o = this.o = options || {};
    this.host = host;
    this.quiet = !!o.quiet;
    this.want = { sign: null, yaw: 0, side: 'right', points: false };
    this.swing = null;         // seconds since it began to show its sides
    this.live = false;
    this.stats = { frames: 0 };
    this.canvas = Object.assign(document.createElement('canvas'), { className: 'h3-canvas', hidden: true });
    this.canvas.setAttribute('role', 'img');
    this.img = Object.assign(document.createElement('img'), { className: 'h3-still', alt: '', hidden: true });
    host.append(this.canvas, this.img);
    this._tick = this._tick.bind(this);
    this._drag();
    this.ready = this._start().catch((err) => {
      if (this.closed) return;
      console.info('Mano 3D no disponible, se usan imágenes:', err && err.message);
      this._stills();
    });
  }

  Box.prototype._start = async function () {
    const gl = this.gl = context(this.canvas, this.o.force);
    if (!gl) throw new Error('sin tarjeta gráfica o sin WebGL2');
    const e = await load();
    if (this.closed) return;
    this.H = e.H;
    this.L = e.L;
    this.poses = e.poses;
    this.look = LOOKS[this.o.look] || LOOKS.claro;
    this.ink = e.L.hex(this.look.ink || INK);
    this.markInk = e.L.hex(this.look.mark || MARK);
    // Nothing is printed on this wall: the smallest atlas, and none of the programs for prints.
    this.scene = await new e.L.Scene(this.canvas, gl, e.L.parseHand(e.bin), {
      tile: 4, wall: 512, map: 512, programs: ['wallHeight', 'relief', 'depth', 'wall', 'hand', 'mark'],
    }).ready();
    if (this.closed) return;
    this.scene.setLook(this.look);
    this.canvas.addEventListener('webglcontextlost', (ev) => { ev.preventDefault(); if (!this.closed) this._stills(); });
    this.now = { rot: null, pose: null, points: 0, marks: new Float32Array(5) };
    this.live = true;
    this.canvas.hidden = false;
    this.img.hidden = true;
    this.sizes = new ResizeObserver(() => this._resize());
    this.sizes.observe(this.host);
    this._resize();
    if (this.o.onReady) this.o.onReady(true);
    this.show({});
  };

  /** Only pictures: no GPU, no WebGL2, no download, or the context was lost. */
  Box.prototype._stills = function () {
    this.live = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas.hidden = true;
    this.img.hidden = false;
    if (this.o.onReady) this.o.onReady(false);
    this.show({});
  };

  Box.prototype._resize = function () {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!this.live || !w || !h) return;
    this.scene.resize(w, h, Math.min(global.devicePixelRatio || 1, this.o.scale || 1.5));
    this.dirty = true;
    this._wake();
  };

  Box.prototype._demo = function () { return DEMOS[this.o.lang || 'lsec'][this.want.sign]; };

  /**
   * change: any of {sign, yaw, side ('right' | 'left'), points}. As in a mirror: the
   * right hand of whoever looks is on their right, like their own on the camera.
   * The posture is always that of the sign: between two signs there is a cut, because
   * the way from one to the other goes through postures of other signs.
   */
  Box.prototype.show = function (change) {
    const w = Object.assign(this.want, change);
    if (change.sign) this.fix(null);
    if (change.sign || 'yaw' in change) this.swing = null;
    if (!w.sign || !this._demo()) return;
    const name = this.o.name ? this.o.name(w) : '';
    this.canvas.setAttribute('aria-label', name);
    if (!this.live) {
      const src = still(w.sign, w.yaw);
      if (!this.img.src.endsWith(src)) this.img.src = src;
      this.img.alt = name;
      this.img.style.transform = w.side === 'right' ? 'scaleX(-1)' : '';
      return;
    }
    this._wake();
  };

  /** Paint the fingers to correct; the posture stays the right one. null: nothing to correct. */
  Box.prototype.fix = function (fix) {
    this.marked = fix ? Array.from(new Set(fix.keys.flatMap((k) => fingersOf(k, fix.shape)))) : [];
    this._wake();
  };

  /** Turn a little to each side and come back. */
  Box.prototype.sides = function () {
    if (this.quiet || !this.live) return;
    this.swing = 0;
    this._wake();
  };

  Box.prototype.setQuiet = function (quiet) {
    this.quiet = quiet;
    if (quiet) this.swing = null;
    this._wake();
  };

  Box.prototype._wake = function () {
    if (!this.live || this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this._tick);
  };

  Box.prototype._target = function () {
    const H = this.H, w = this.want, rot = this._demo().rot, room = this._room(w.sign);
    const mirror = w.side === 'right', m = mirror ? -1 : 1, swing = this.swing === null ? 0 : swingAt(this.swing);
    return {
      pose: this.poses[w.sign], mirror: mirror, points: w.points ? 1 : 0, up: room.up, side: room.side,
      rot: H.qeuler(rot[0], (rot[1] + w.yaw + swing) * m, rot[2] * m),
    };
  };

  Box.prototype._tick = function (time) {
    this.raf = requestAnimationFrame(this._tick);
    if (time - this.last < 1000 / FPS - 4) return;
    const dt = Math.min(0.08, Math.max(0, (time - this.last) / 1000)), n = this.now, H = this.H;
    this.last = time;
    if (!this.want.sign) { this._sleep(); return; }
    if (this.swing !== null && (this.swing += dt) >= SWING.time) this.swing = null;
    const t = this._target(), cut = n.pose !== t.pose || n.mirror !== t.mirror, snap = cut || this.quiet;
    if (cut) Object.assign(n, { pose: t.pose, mirror: t.mirror, up: t.up, side: t.side, rot: t.rot });
    let far = 1 - Math.abs(n.rot[0] * t.rot[0] + n.rot[1] * t.rot[1] + n.rot[2] * t.rot[2] + n.rot[3] * t.rot[3]);
    n.rot = this.dragging || snap ? t.rot : H.qmix(n.rot, t.rot, 1 - Math.exp(-dt * 7));
    const dp = t.points - n.points;
    n.points = snap || Math.abs(dp) < 0.02 ? t.points : n.points + dp * (1 - Math.exp(-dt * 4));
    for (let f = 0; f < 5; f++) {
      const d = (this.marked && this.marked.includes(f) ? 1 : 0) - n.marks[f];
      far = Math.max(far, Math.abs(d));
      n.marks[f] = snap || Math.abs(d) < 0.03 ? n.marks[f] + d : n.marks[f] + d * (1 - Math.exp(-dt * 9));
    }
    if (far > 0.0004 || Math.abs(dp) > 0 || cut || this.dirty) this._draw();
    else if (this.swing === null) this._sleep(); // a still hand costs nothing
    this.dirty = false;
  };
  Box.prototype._sleep = function () { cancelAnimationFrame(this.raf); this.raf = 0; };

  /** Room a posture needs above and beside the palm, in hand lengths: a fist is seen closer than an open hand. */
  Box.prototype._room = function (id) {
    const all = this.rooms || (this.rooms = {});
    if (!all[id]) {
      const points = this.H.landmarks(this.H.solve(this.scene.rig, this.poses[id]));
      all[id] = {
        up: Math.max(0.42, ...points.map((p) => (p[1] - 0.012) / this.H.HAND)),
        side: Math.max(0.34, ...points.map((p) => Math.hypot(p[0], p[2]) / this.H.HAND)), // whatever the turn
      };
    }
    return all[id];
  };

  Box.prototype._draw = function () {
    const s = this.scene, n = this.now, w = s.width, h = s.height, flat = this.look.flat;
    const up = n.up + 0.1, size = Math.min((h * 0.96) / (up + 0.52), (w * 0.49) / (n.side + 0.24)), top = (h - size * (up + 0.52)) / 2;
    this.stats.frames++;
    s.render(Object.assign({ x: 0, y: 0, w: w, h: h, lamp: { x: w * 0.7, y: h * 0.2, z: 260, power: 0.25 }, band: 1e6 }, SUN), [], [], 1, {
      x: w / 2, y: top + size * up, z: size * 0.42, size: size, rot: n.rot, pose: n.pose, mirror: n.mirror, arm: 0.05,
      inkA: this.ink, inkB: this.ink, flow: 1, wet: 0.75, points: n.points, marks: n.marks, markInk: this.markInk,
      pointInk: flat ? this.L.hex(this.look.wall) : null, pointRim: flat ? this.ink : null,
    });
  };

  /** Drag sideways to turn it; a vertical swipe keeps scrolling the page. */
  Box.prototype._drag = function () {
    const c = this.canvas;
    let from = null;
    c.addEventListener('pointerdown', (e) => { from = { x: e.clientX, yaw: this.want.yaw }; this.dragging = true; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', (e) => {
      if (!from) return;
      let yaw = from.yaw + (e.clientX - from.x) * (this.want.side === 'right' ? -0.7 : 0.7);
      yaw = ((yaw + 540) % 360) - 180;
      this.show({ yaw: yaw });
      if (this.o.onTurn) this.o.onTurn(yaw);
    });
    ['pointerup', 'pointercancel'].forEach((t) => c.addEventListener(t, () => { from = null; this.dragging = false; }));
  };

  Box.prototype.close = function () {
    this.closed = true;
    this.live = false;
    cancelAnimationFrame(this.raf);
    if (this.sizes) this.sizes.disconnect();
    release(this.gl); // even if the scene never came: the camera's engine gets all of the GPU back now, not at the next cleanup
    this.canvas.remove();
    this.img.remove();
  };

  /** The painted fingers, also over the camera's drawing: same finger, same colour. */
  api.paintFingers = function (c, landmarks, fingers, w, h) {
    const line = (color, width) => {
      c.strokeStyle = color;
      c.lineWidth = width;
      fingers.forEach((f) => {
        c.beginPath();
        FINGER_POINTS[f].forEach((i, n) => c[n ? 'lineTo' : 'moveTo'](landmarks[i].x * w, landmarks[i].y * h));
        c.stroke();
      });
    };
    c.save();
    c.lineCap = c.lineJoin = 'round';
    line('rgba(22,24,43,.85)', w / 40);
    line(MARK, w / 64);
    c.restore();
  };

  // ── The box with its controls ──────────────────────────────────────────────

  const VIEW_KEY = 'maki.vista'; // the landing page's preferences: one «Quieto» for the whole site
  function readView() { try { return JSON.parse(localStorage.getItem(VIEW_KEY)) || {}; } catch (_) { return {}; } }
  const still3 = global.matchMedia('(prefers-reduced-motion: reduce)');
  const isQuiet = () => still3.matches || readView().movimiento === 'quieto';
  function lookOf() {
    const c = readView().contraste, more = global.matchMedia('(prefers-contrast: more)').matches;
    return LOOKS[c] ? c : more && (!c || c === 'auto') ? 'contraste-oscuro' : 'claro';
  }

  /**
   * options: lang, name(want) → text for screen readers, note (text under the hand, after the one about the mirror),
   * side, points (first values), onChange({side, points}), plus those of `create`
   */
  function Panel(host, options) {
    const o = this.o = options || {};
    this.host = host;
    host.classList.add('h3');
    host.innerHTML = '<div class="h3-stage"><p class="h3-wait" role="status">Preparando la mano…</p><p class="h3-mark" hidden></p></div>'
      + '<div class="h3-controls">'
      + '<label class="h3-turn"><span>Girar la mano</span><input type="range" min="-180" max="180" step="15" value="0"></label>'
      + '<div class="h3-buttons">'
      + '<button type="button" data-do="back" aria-pressed="false">Por detrás</button>'
      + '<button type="button" data-do="side" aria-pressed="false">Mano izquierda</button>'
      + '<button type="button" data-do="points" aria-pressed="false">21 puntos</button>'
      + '<button type="button" data-do="sides">Ver los lados</button>'
      + '<button type="button" data-do="quiet" aria-pressed="false">Quieto</button>'
      + '</div><p class="h3-note"></p></div>';
    this.stage = host.querySelector('.h3-stage');
    this.range = host.querySelector('input');
    this.mark = host.querySelector('.h3-mark');
    this.button = (name) => host.querySelector('[data-do=' + name + ']');
    this.box = new Box(this.stage, Object.assign({}, o, {
      quiet: isQuiet(), look: o.look || lookOf(),
      onTurn: (yaw) => this._show({ yaw: yaw }),
      onReady: (live) => this._mode(live),
    }));
    this.box.want.side = o.side || 'right';
    this.box.want.points = !!o.points;
    this.range.addEventListener('input', () => this.turn(+this.range.value));
    host.addEventListener('click', this._click = (e) => {
      const b = e.target.closest('[data-do]'), w = this.box.want;
      if (!b) return;
      const what = b.dataset.do;
      if (what === 'back') this.turn(this._behind() ? 0 : 180);
      if (what === 'side') this.side(w.side === 'right' ? 'left' : 'right', true);
      if (what === 'points') { this._show({ points: !w.points }); this._changed({ points: w.points }); }
      if (what === 'sides') this.box.sides();
      if (what === 'quiet') {
        const v = readView();
        v.movimiento = v.movimiento === 'quieto' ? 'auto' : 'quieto';
        try { localStorage.setItem(VIEW_KEY, JSON.stringify(v)); } catch (_) { /* blocked */ }
        this._quiet();
      }
    });
    still3.addEventListener('change', this._motion = () => this._quiet());
    this._show({});
    this._quiet();
  }
  Panel.prototype._behind = function () { return Math.abs(this.box.want.yaw) > 90; };
  Panel.prototype._changed = function (what) { if (this.o.onChange) this.o.onChange(what); }; // only what was chosen: the side also follows the camera
  Panel.prototype._quiet = function () {
    const q = isQuiet(), b = this.button('quiet');
    b.setAttribute('aria-pressed', String(q));
    b.disabled = still3.matches; // the system already asks for stillness
    this.button('sides').disabled = q;
    this.box.setQuiet(q);
  };
  Panel.prototype._mode = function (live) {
    this.host.classList.toggle('h3-pictures', !live);
    this.host.querySelector('.h3-wait').hidden = true;
    this.range.step = live ? 15 : 90;
    ['points', 'sides', 'quiet'].forEach((n) => { this.button(n).hidden = !live; });
  };
  Panel.prototype._show = function (change) {
    this.box.show(change);
    const w = this.box.want;
    this.range.value = w.yaw;
    this.range.setAttribute('aria-valuetext', yawText(w.yaw));
    this.button('back').setAttribute('aria-pressed', String(this._behind()));
    this.button('side').setAttribute('aria-pressed', String(w.side === 'left'));
    this.button('points').setAttribute('aria-pressed', String(w.points));
    this.host.querySelector('.h3-note').textContent = mirrorText(w.yaw) + (this.note ? ' ' + this.note : '');
  };
  Panel.prototype.turn = function (yaw) { this._show({ yaw: yaw }); };
  /** `chosen`: the person asked for it, so the camera no longer decides which hand is shown. */
  Panel.prototype.side = function (side, chosen) {
    if (chosen) this.chosen = true;
    else if (this.chosen || side === this.box.want.side) return;
    this._show({ side: side });
    if (chosen) this._changed({ side: side });
  };
  /** The same sign again keeps the turn it had. */
  Panel.prototype.sign = function (id, note) {
    this.note = note || '';
    this._mark('');
    this._show(id === this.box.want.sign ? { sign: id } : { sign: id, yaw: 0 });
  };
  Panel.prototype._mark = function (text) { this.mark.hidden = !text; this.mark.textContent = text; };
  /** keys: checks of the recognizer to correct now; [] when there is nothing to correct. */
  Panel.prototype.fix = function (keys, shape) {
    this.box.fix(keys.length ? { keys: keys, shape: shape } : null);
    this._mark(markText(keys, shape));
  };
  Panel.prototype.close = function () {
    still3.removeEventListener('change', this._motion);
    this.host.removeEventListener('click', this._click);
    this.box.close();
    this.host.textContent = '';
    this.host.classList.remove('h3', 'h3-pictures');
  };

  api.create = (host, options) => new Box(host, options);
  api.panel = (host, options) => new Panel(host, options);
  api.load = load;
  global.HO = global.HO || {};
  global.HO.Hand3D = api;
})(typeof window !== 'undefined' ? window : globalThis);
