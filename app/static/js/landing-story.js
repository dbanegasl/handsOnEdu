/**
 * HandsOnEdu — what the landing page's hand does (REQ-025)
 *
 * The page places the hand: every `[data-spot]` element is a station and the
 * hand goes to the one nearest the middle of the window. This file decides its
 * pose, its paint and what it leaves on the wall; landing-scene.js draws it.
 *
 * Coordinates are page pixels (y down). The canvas is taller than the window
 * and scrolls with the page, so wall and text never drift apart; each frame it
 * is moved back around the window. Nothing is drawn when nothing changes.
 */
(function (global) {
  'use strict';

  const H = global.HO.LandingHand;
  const Wall = global.HO.LandingScene;
  const hex = Wall.hex;

  const INK = {
    achiote: '#D93A1E', anil: '#1F3FBF', retama: '#F6B60D', hoja: '#13805B', cucarda: '#E4577F', naranjilla: '#EE7622',
  };
  const DAY = { sun: [-0.62, 0.55, 0.56], sunTint: [1, 0.99, 0.97] };
  // The five contrast modes: same names as the reading panel.
  const LOOKS = {
    'claro': { wall: '#F6F5F2', band: '#1F3FBF', plaster: '#EFECE4', shade: [0.86, 0.88, 0.96], relief: 1 },
    'suave': { wall: '#EADFC8', band: '#1C3A9E', plaster: '#E6DAC0', shade: [0.88, 0.87, 0.90], relief: 0.5, soft: [0.42, 0.66] },
    'oscuro': { wall: '#11131F', band: '#1B2A6B', plaster: '#D9D4C6', shade: [0.8, 0.8, 0.9], relief: 1, night: true },
    'contraste-claro': { wall: '#FFFFFF', band: '#000000', shade: [1, 1, 1], relief: 0, flat: true, ink: '#000000', outline: '#FFFFFF' },
    'contraste-oscuro': { wall: '#000000', band: '#000000', shade: [1, 1, 1], relief: 0, flat: true, ink: '#FFF04A', outline: '#000000' },
  };

  const PLAY_INK = { answer: 'retama', draw: 'achiote', piano: 'cucarda', game: 'naranjilla' };

  // Stations. Lengths in units of the spot (its shorter side × `--hands`, landing.css), from its centre;
  // rotation in degrees (x, y, z); yaw 180 shows the back of the hand, palm to the wall.
  const SPOTS = {
    hero: { hand: { x: 0.24, y: 0.17, z: 0.34, size: 0.74, rot: [-10, 204, -20], pose: 'rest' }, ink: 'achiote',
      print: { x: -0.2, y: -0.14, size: 0.62, rot: 0.13, ink: 'achiote', person: 0 }, second: { x: -0.02, y: 0.33, size: 0.4, rot: -0.3 },
      wide: { hand: { x: 0.4, y: -0.02, z: 0.2, size: 0.62 }, print: { x: -0.3, y: 0.02, size: 0.72 }, second: { x: 0.06, y: -0.14, size: 0.34, rot: 0.12 } } },
    ve: { hand: { x: 0, y: -0.06, z: 0.3, size: 0.92, rot: [-5, -14, 2], pose: 'one', points: 1 }, ink: 'anil' },
    sign: { hand: { x: 0, y: -0.08, z: 0.3, size: 0.66, rot: [-4, 0, 0], pose: 'two' }, ink: 'achiote' },
    play: { hand: { x: 0, y: 0.08, z: 0.3, size: 0.68, rot: [-6, -12, 0], pose: 'three' }, ink: 'retama', wide: { hand: { x: 0.26, y: -0.08, z: 0.22, size: 0.64 } } },
    avisa: { hand: { x: 0, y: 0, z: 0.34, size: 0.72, rot: [-6, -16, 3], pose: 'four' }, ink: 'hoja' },
    care: { hand: { x: 0.2, y: -0.3, z: 0.4, size: 1.24, rot: [0, 236, 84], pose: 'care', arm: 0.34 }, ink: 'cucarda',
      prints: [{ x: -0.39, y: 0.3, size: 0.46, rot: 0.1, ink: 'anil', person: 3, wet: 0.5 }, { x: 0.05, y: 0.38, size: 0.41, rot: -0.1, ink: 'retama', person: 2, wet: 0.4 }, { x: 0.45, y: 0.32, size: 0.34, rot: 0.14, ink: 'hoja', person: 6, wet: 0.4 }] },
    ways: { hand: { x: 0, y: 0.06, z: 0.26, size: 0.64, rot: [-4, 0, 0], pose: 'five' }, ink: 'cucarda' },
    gap: { hand: { x: 0.34, y: 0.3, z: 0.4, size: 0.6, rot: [-12, 206, -24], pose: 'rest' }, ink: 'naranjilla' },
  };

  const OWN = 13, OWN_COUNT = 12; // tiles for the visitor's own shapes: one per stored print, so none is ever repainted

  /** A station's part (hand, print …), with its changes for a spot wider than tall. */
  function part(name, key, wide) {
    const s = SPOTS[name];
    return wide && s.wide && s.wide[key] ? Object.assign({}, s[key], s.wide[key]) : s[key];
  }

  /** Repeatable random numbers: the mural is the same for everybody. */
  function seeded(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Hands of every size over `area`, leaving `holes` ({x, y, w, h}) free. */
  function mural(area, holes, unit) {
    const rnd = seeded(20261224), out = [], inks = Object.keys(INK), people = [0, 1, 2, 3, 4, 8, 9, 11, 0, 2, 3, 1, 4, 5, 6, 7, 10];
    const count = Math.min(150, Math.round((area.w * area.h) / (unit * unit * 0.42)));
    for (let tries = 0; out.length < count && tries < count * 14; tries++) {
      const small = Math.max(0.42, 1 - tries / (count * 6));
      const size = unit * (0.42 + 0.72 * Math.pow(rnd(), 1.5)) * small;
      const x = area.x + rnd() * area.w, y = area.y + rnd() * area.h, r = size * 0.5;
      const mirror = rnd() < 0.5, rot = (rnd() - 0.5) * 1.1, ink = inks[Math.floor(rnd() * inks.length)], person = people[Math.floor(rnd() * people.length)];
      if (y - r * 0.6 < area.y) continue;
      if (holes.some((h) => x + r > h.x && x - r < h.x + h.w && y + r > h.y && y - r < h.y + h.h)) continue;
      if (out.some((o) => Math.hypot(o.x - x, o.y - y) < (o.size + size) * 0.46)) continue;
      out.push({ x: x, y: y, size: size, rot: rot, mirror: mirror, ink: ink, person: person });
    }
    return out;
  }

  /** A class with their hands up, side by side; neighbours never share a colour. */
  function row(r, many) {
    const rnd = seeded(7), order = ['retama', 'anil', 'achiote', 'hoja', 'cucarda', 'naranjilla', 'anil', 'hoja', 'retama', 'achiote', 'cucarda', 'hoja', 'naranjilla'];
    const people = [2, 3, 0, 1, 2, 6, 4, 3, 9, 2, 5, 8], n = many || Math.max(5, Math.round(r.w / Math.max(74, r.h * 0.62)));
    return Array.from({ length: n }, (_, i) => ({
      size: r.h * (0.52 + 0.26 * rnd()), x: r.x + ((i + 0.5) / n) * r.w + (rnd() - 0.5) * 14, y: r.y + r.h * 0.52 + (rnd() - 0.5) * r.h * 0.2,
      rot: (rnd() - 0.5) * 0.5, mirror: rnd() < 0.5, ink: order[i % 13], person: people[i % 12],
    }));
  }

  // ── Director ───────────────────────────────────────────────────────────────

  /**
   * options: canvas, gl, hand (ArrayBuffer), look (contrast mode), quiet (no motion),
   * spots() → {name: element}, areas() → {height, hands, mural, holes, row, washes, band},
   * onRead(points), onProp(kind, value), onLost(), onStamp(print)
   */
  function Story(options) {
    this.o = options;
    this.canvas = options.canvas;
    this.scene = new Wall.Scene(options.canvas, options.gl, Wall.parseHand(options.hand), {});
    this.quiet = !!options.quiet;
    this.paused = false;
    this.time = 0;
    this.version = 1;
    this.scale = Math.min(global.devicePixelRatio || 1, 1.75);
    this.pace = { scale: this.scale, max: this.scale };
    this.prints = { set: [], mine: [], strokes: [], bubbles: [] };
    this.pointer = { x: 0.3, y: 0.3, on: 0 };
    this.lamp = { x: 0, y: 0 };
    this.station = null;
    this.over = null;     // what the current act asks of the hand
    this.queue = [];
    this.sign = { pose: 'num_2', yaw: 0, mirror: false };
    this.playing = 'answer';
    this.h = { x: 0, y: 0, z: 200, size: 300, rot: H.qeuler(0, 200, 0), pose: Float32Array.from(H.POSES.rest), vx: 0, vy: 0, points: 0, flow: 1, mirror: false, arm: 0.03 };
    this.inkA = this.inkB = hex(INK.achiote);
    this.setLook(options.look, true);
    this._tick = this._tick.bind(this);
    options.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.stop(); this.o.onLost(); });
  }

  Story.prototype.start = async function () {
    await this.scene.ready();
    const base = H.printOf(this.scene.rig);
    this.base = base;
    this.scene.bakeTile(12, null, null, 3);
    for (let i = 0; i < H.PEOPLE.length; i++) {
      const v = H.variant(base, H.PEOPLE[i]);
      this.scene.bakeTile(i, v.points, v.radius, i + 1);
      if (i % 3 === 2) await this.scene.settle();
    }
    this.layout();
    await this.scene.settle();
    this._place(true);
    this.running = true;
    this.last = performance.now();
    this.dirty = 3;
    this._raf = requestAnimationFrame(this._tick);
    return this;
  };

  Story.prototype.stop = function () {
    this.running = false;
    cancelAnimationFrame(this._raf);
  };

  /** Give a visitor's own hand a tile no other print is using → tile number. */
  Story.prototype.bakeOwn = function (shape) {
    const used = this.prints.mine.concat(this.queue, this.pressing || []).map((p) => p.tile);
    let tile = OWN;
    while (used.includes(tile) && tile < OWN + OWN_COUNT - 1) tile++;
    this.scene.bakeTile(tile, shape.points, shape.radius, tile + 8);
    return tile;
  };

  Story.prototype.setLook = function (name, first) {
    this.look = LOOKS[name] || LOOKS.claro;
    this.scene.setLook(this.look);
    this._recolor();
    if (!first) this._dip(this.inkName || 'achiote', true);
    this.wake();
  };

  Story.prototype._recolor = function () {
    const flat = this.look.ink && hex(this.look.ink);
    this.ink = (name) => flat || hex(INK[name]);
    ['set', 'mine', 'strokes', 'bubbles'].forEach((k) => this.prints[k].forEach((p) => { p.rgb = p.blank ? this._blank() : this.ink(p.ink); if (p.blank) p.wet = this.look.flat ? -1 : 0; }));
    this.version++;
  };

  /** Colour of the place that is still free on the mural: bare lime, only its relief shows. */
  Story.prototype._blank = function () {
    return this.look.flat ? hex(this.look.ink) : hex(this.look.wall).map((c) => c * (this.look.night ? 1.7 : 0.93));
  };

  Story.prototype.wake = function () { this.dirty = Math.max(this.dirty || 0, 2); };

  // ── Layout ─────────────────────────────────────────────────────────────────

  Story.prototype.layout = function () {
    const vw = document.documentElement.clientWidth, vh = global.innerHeight;
    const areas = this.o.areas(), docH = areas.height;
    this.vw = vw; this.vh = vh; this.docH = docH;
    this.margin = Math.round(Math.min(vh * 0.12, 120));
    this.cw = vw; this.ch = Math.min(docH, vh + this.margin * 2);
    this.canvas.style.width = this.cw + 'px';
    this.canvas.style.height = this.ch + 'px';
    this.scene.resize(this.cw, this.ch, this.scale);
    this.areas = areas;
    this.spots = this.o.spots();
    const set = [];
    const hero = this._spotRect('hero');
    if (hero) {
      const p = part('hero', 'print', hero.wide);
      set.push({ x: hero.cx + p.x * hero.u, y: hero.cy + p.y * hero.u, size: p.size * hero.u, rot: p.rot, ink: p.ink, person: p.person, wet: 0.9 });
      this.heroPrint = set[0];
      if (this.second) set.push(this._second(hero));
    }
    const care = this._spotRect('care');
    if (care) SPOTS.care.prints.forEach((p) => set.push(Object.assign({}, p, { x: care.cx + p.x * care.u, y: care.cy + p.y * care.u, size: p.size * care.u })));
    if (areas.row) row(areas.row).forEach((p) => set.push(p));
    if (areas.mural) {
      const unit = Math.max(96, Math.min(230, vw * 0.15));
      mural(areas.mural, areas.holes, unit).forEach((p) => set.push(p));
      const g = this._spotRect('gap');
      if (g) { this.gap = { x: g.cx, y: g.cy, size: g.u * 0.74, rot: 0.08 }; set.push(Object.assign({ blank: true, person: 0 }, this.gap)); }
    }
    this.prints.set = set.map((p) => this._print(p));
    this.prints.mine.forEach((p) => { const at = this.o.locate(p.at); if (at) { p.x = at.x; p.y = at.y; } });
    this.version++;
    this.wake();
  };

  Story.prototype._print = function (p) {
    p.tile = p.tile == null ? p.person || 0 : p.tile;
    p.rgb = p.blank ? this._blank() : this.ink(p.ink);
    p.wet = p.blank && this.look.flat ? -1 : p.wet || 0; p.alpha = p.alpha == null ? 1 : p.alpha;
    return p;
  };

  Story.prototype._spotRect = function (name) {
    const el = this.spots[name];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { cx: r.left + r.width / 2, cy: r.top + global.scrollY + r.height / 2, h: r.height, u: Math.min(r.width, r.height) * this.areas.hands, wide: r.width > r.height * 1.12 };
  };

  // ── The hand's stations ────────────────────────────────────────────────────

  Story.prototype._nearest = function () {
    let best = null, bestD = Infinity;
    for (const name of Object.keys(SPOTS)) {
      const r = this._spotRect(name);
      if (!r) continue;
      const d = Math.abs(r.cy - global.scrollY - this.vh / 2) * (name === this.station ? 0.8 : 1);
      if (d < bestD) { bestD = d; best = name; }
    }
    return best;
  };

  Story.prototype._place = function (now) {
    const name = this._nearest();
    if (!name || (name === this.station && !now)) return;
    const from = this.station;
    this.station = name;
    this.over = null;
    this.act = null;
    this._flush();
    if (this.camera) return;
    this._dip(name === 'play' ? PLAY_INK[this.playing] : SPOTS[name].ink, now || this.quiet);
    this.act = this._acts(name, from);
    this.wait = name === 'play' && !now ? 0.5 : 0; // the sum is written when the hand is there
    if (now) { const t = this._target(); Object.assign(this.h, { x: t.x, y: t.y, z: t.z, size: t.size, rot: t.rot, points: t.points, mirror: t.mirror }); this.h.pose = Float32Array.from(t.pose); }
  };

  /** Dip the hand in another colour: the paint runs from the wrist to the fingertips. */
  Story.prototype._dip = function (name, now) {
    const to = this.ink(name);
    this.inkName = name;
    if (now) { this.inkA = this.inkB = to; this.h.flow = 1; return; }
    if (to.join() === this.inkB.join()) return;
    this.inkA = this.h.flow > 0.5 ? this.inkB : this.inkA;
    this.inkB = to;
    this.h.flow = 0;
  };

  Story.prototype._target = function () {
    const r = this._spotRect(this.station) || { cx: this.vw / 2, cy: global.scrollY + this.vh * 1.6, u: 300 };
    const base = part(this.station || 'hero', 'hand', r.wide), o = this.over || {}, u = r.u;
    const get = (k) => (o[k] == null ? base[k] : o[k]);
    let rot = get('rot').slice(), pose = get('pose'), mirror = !!o.mirror;
    if (this.station === 'sign' && !this.over) { pose = this.counting ? 'two' : this.sign.pose; rot = [-4, this.sign.yaw, 0]; mirror = this.sign.mirror; }
    if (mirror) { rot[1] = -rot[1]; rot[2] = -rot[2]; }
    const t = {
      x: o.px == null ? r.cx + get('x') * u * (mirror ? -1 : 1) : o.px, y: o.py == null ? r.cy + get('y') * u : o.py,
      z: get('z') * u, size: get('size') * u, rot: null, pose: typeof pose === 'string' ? H.POSES[pose] : pose,
      points: get('points') || 0, mirror: mirror, rate: o.rate || 6, arm: get('arm') || 0.03,
    };
    if (o.size == null && o.psize) t.size = o.psize;
    if (o.pz != null) t.z = o.pz;
    if (!this.quiet && !this.paused && !o.still) { // it breathes, and leans towards the pointer
      const a = this.time;
      t.y += Math.sin(a * 1.25) * u * 0.008; t.x += Math.sin(a * 0.7 + 1) * u * 0.006;
      rot[0] += Math.sin(a * 0.9) * 1.6 + (this.pointer.y - 0.5) * -9 * this.pointer.on;
      rot[1] += Math.sin(a * 0.6 + 2) * 2.4 + (this.pointer.x - 0.5) * 14 * this.pointer.on;
      rot[2] += Math.sin(a * 0.8 + 4) * 0.9;
    }
    t.rot = H.qeuler(rot[0], rot[1], rot[2]);
    return t;
  };

  // ── Acts: small scripts; `yield s` waits s seconds ─────────────────────────

  Story.prototype._acts = function (name, from) {
    if (name === 'hero') return this.second ? null : this._intro();
    if (name === 've') return this._look();
    if (name === 'sign') return this._count(from);
    if (name === 'play') return this._play(this.playing);
    if (name === 'avisa') return this._raise();
    if (name === 'care') return this._shelter();
    if (name === 'gap') return this._invite();
    return null;
  };

  Story.prototype._second = function (r) {
    const p = part('hero', 'second', r.wide);
    return { x: r.cx + p.x * r.u, y: r.cy + p.y * r.u, size: r.u * p.size, rot: p.rot, ink: 'retama', person: 2, wet: this.second };
  };

  /** A visitor's print belongs to a place of the page, which may have moved meanwhile. */
  Story.prototype._settle = function (print) {
    const at = print.at && this.o.locate(print.at);
    if (at) { print.x = at.x; print.y = at.y; }
  };

  /** Press the wall at page point (x, y) and leave `print` there. */
  Story.prototype._press = function* (print, fast) {
    this._settle(print);
    if (print.ink !== this.inkName) this._dip(print.ink);
    const rz = ((print.rot || 0) * 180) / Math.PI, k = fast ? 0.7 : 1, size = print.size;
    this.over = { px: print.x, py: print.y, pz: size * 0.55, psize: size, size: null, rot: [-14, 186, rz], pose: 'five', rate: fast ? 13 : 8, mirror: print.mirror, still: true, points: 0 };
    yield 0.42 * k;
    this.over = Object.assign({}, this.over, { pz: size * 0.075, rot: [0, 180, rz], pose: 'flat', rate: 20 });
    yield 0.17;
    print.wet = 1;
    print.alpha = 1;
    this._settle(print);
    (print.at ? this.prints.mine : this.prints.set).push(this._print(print));
    this.pressing = null;
    this.version++;
    this.pressed = this.time;
    if (print.done) print.done();
    yield 0.2;
    this.over = Object.assign({}, this.over, { pz: size * 0.6, rot: [-16, 188, rz], pose: 'five', rate: 9 });
    yield 0.24;
    this.over = null;
  };

  Story.prototype._intro = function* () {
    yield 0.5;
    // Out of the frame, back with other paint, open, press. On a phone the text is right below: out by the side.
    const beside = this.vw <= 700, off = this._spotRect('hero');
    this.over = { x: beside && off ? this.vw / off.u : 0.62, y: beside ? -0.1 : 1.25, rot: [-20, 206, -30], pose: 'fist', rate: 5 };
    yield 0.62;
    this._dip('retama', true);
    this.over = { x: beside ? 0.5 : 0.3, y: beside ? -0.1 : 0.5, z: beside ? 0.4 : 0.6, rot: [-24, 200, -16], pose: 'rest', rate: 6 };
    yield 0.62;
    const r = this._spotRect('hero');
    if (r) { this.second = 1; yield* this._press(this._second(r)); }
    yield 0.5;
    this._dip('achiote');
  };

  Story.prototype._look = function* () {
    for (;;) for (const pose of ['one', 'one', 'five', 'i', 'three', 'fist', 'l']) {
      this.over = { pose: pose, rot: [-5, pose === 'one' ? -14 : -14 + (pose.length * 13) % 34, 2], points: 1, rate: 4.5 };
      yield 2.4;
    }
  };

  Story.prototype._count = function* () {
    this.counting = true;
    yield 1.1;
    this.counting = false;
  };

  Story.prototype._raise = function* () {
    for (;;) {
      yield 3;
      for (const a of [10, -8, 8, 0]) { this.over = { rot: [-6, -16, 3 + a], rate: 7 }; yield 0.32; }
      this.over = null;
    }
  };

  /** A big hand over three small ones: it comes closer, and stays. */
  Story.prototype._shelter = function* () {
    for (;;) {
      yield 1.6;
      this.over = { y: -0.25, z: 0.33, rot: [0, 240, 87], rate: 2.2 };
      yield 2.8;
      this.over = null;
    }
  };

  Story.prototype._invite = function* () {
    for (;;) {
      yield 2.6;
      this.over = { x: 0.1, y: 0.1, z: 0.3, rot: [-8, 190, -8], pose: 'five', rate: 4 };
      yield 1;
      this.over = null;
    }
  };

  /** Change of trade: the same hand answers, draws, plays the piano or copies gestures. */
  Story.prototype.play = function (kind) {
    if (this.playing === kind) return;
    this.playing = kind;
    this.prints.strokes.length = 0;
    this.version++;
    this.o.onProp(kind, null);
    if (this.station === 'play') { this._dip(PLAY_INK[kind], this.quiet); this.over = null; this.act = this._play(kind); this.wait = 0; }
    this.wake();
  };

  Story.prototype._play = function (kind) {
    if (this.quiet) return null;
    return { answer: this._answer, draw: this._draw, piano: this._piano, game: this._game }[kind].call(this);
  };

  Story.prototype._answer = function* () {
    for (;;) for (const [ask, pose] of [['2 + 1', 'three'], ['5 − 4', 'one'], ['2 + 2', 'four']]) {
      this.o.onProp('answer', ask);
      this.over = { pose: 'fist', rate: 7 };
      yield 1;
      this.over = { pose: pose, rate: 7 };
      yield 2.6;
    }
  };

  Story.prototype._game = function* () {
    const poses = ['fist', 'one', 'two', 'three', 'four', 'five'];
    for (let i = 5; ; i = (i * 3 + 2) % 6 === i ? (i + 1) % 6 : (i * 3 + 2) % 6) {
      this.o.onProp('game', i);
      yield 0.55;
      this.over = { pose: poses[i], rate: 11, rot: [-6, i % 2 ? -18 : 8, 0] };
      yield 1.15;
    }
  };

  Story.prototype._draw = function* () {
    const inks = ['achiote', 'anil', 'hoja', 'cucarda'];
    for (let turn = 0; ; turn++) {
      this.prints.strokes.length = 0;
      this.version++;
      this._dip(inks[turn % 4]);
      const path = []; // a sun, the first thing anybody paints
      for (let a = 0; a <= 48; a++) path.push([-0.03 + 0.13 * Math.sin((a / 48) * 6.7), -0.12 - 0.13 * Math.cos((a / 48) * 6.7)]);
      for (let k = 0; k < 8; k++) { const a = (k / 8) * 6.283 + 0.3; path.push(null); for (let j = 0; j <= 8; j++) path.push([-0.03 + (0.19 + j * 0.0125) * Math.sin(a), -0.12 - (0.19 + j * 0.0125) * Math.cos(a)]); }
      let lifted = true;
      for (const p of path) {
        const r = this._spotRect('play');
        if (!p || !r) { lifted = true; continue; }
        const k = r.wide ? 0.72 : 1, x = r.cx + p[0] * k * r.u, y = r.cy + (p[1] * k - (r.wide ? 0.12 : 0)) * r.u; // a low stage (phone): smaller and higher
        this.over = { tip: [x, y], pz: (lifted ? 0.2 : 0.115) * k * r.u, rot: [-26, 196, -24], pose: 'one', rate: 24, still: true, size: 0.6 * k };
        yield lifted ? 0.24 : 0.026;
        this.prints.strokes.push(this._print({ x: x, y: y, size: r.u * 0.046 * k, rot: Math.atan2(p[0], p[1]) + 0.4, ink: this.inkName, tile: 12, wet: 1 }));
        this.version++;
        lifted = false;
      }
      const low = (this._spotRect('play') || {}).wide;
      this.over = { x: low ? 0.36 : 0.26, y: low ? -0.02 : 0.3, rot: [-10, 204, -20], pose: 'rest', rate: 5 };
      yield 3.2;
      for (let a = 1; a > 0; a -= 0.08) { this.prints.strokes.forEach((s) => { s.alpha = a; }); this.version++; yield 0.03; }
    }
  };

  Story.prototype._piano = function* () {
    const inks = ['anil', 'achiote', 'retama', 'hoja', 'naranjilla'], tune = [0, 1, 2, 4, 2, 1, 0, 2, 3, 1, 2, 0];
    const finger = ['t', 'i', 'm', 'r', 'p'];
    this.over = { x: 0, y: (this._spotRect('play') || {}).wide ? -0.06 : 0.12, z: 0.13, rot: [-16, 184, 0], pose: 'five', rate: 7, still: true };
    yield 0.9;
    const tips = [4, 8, 12, 16, 20].map((i) => this.scene.points[i].slice());
    const r = this._spotRect('play');
    tips.forEach((t, i) => this.prints.strokes.push(this._print({ x: t[0], y: -t[1] - r.u * (i ? 0.02 : 0), size: r.u * 0.085, rot: i, ink: inks[i], tile: 12, wet: 0, alpha: 0.55 })));
    this.version++;
    for (let i = 0; ; i++) {
      const k = tune[i % tune.length], spec = {};
      finger.forEach((f, j) => { spec[f] = H.SPECS.five[f].slice(); if (j === k) { if (j) { spec[f][1] = 30; spec[f][2] = 14; } else spec[f][0] = 22; } });
      this.over = Object.assign({}, this.over, { pose: H.makePose(spec), rate: 20 });
      yield 0.12;
      const key = this.prints.strokes[k];
      if (key) { key.alpha = 1; key.wet = 1; key.fade = true; this.version++; }
      yield 0.14;
      this.over = Object.assign({}, this.over, { pose: 'five', rate: 14 });
      yield i % 4 === 3 ? 0.5 : 0.2;
    }
  };

  // ── What the visitor does ──────────────────────────────────────────────────

  /** The hand leaves before finishing: what the visitor asked for goes to the wall anyway. */
  Story.prototype._flush = function () {
    if (this.pressing) this.queue.unshift(this.pressing);
    this.pressing = null;
    this.stamping = false;
    this.queue.splice(0).forEach((p) => this._leave(p));
  };

  /** The print, without the hand. */
  Story.prototype._leave = function (print) {
    print.wet = 1;
    print.alpha = 1;
    this._settle(print);
    this.prints.mine.push(this._print(print));
    this.version++;
    if (print.done) print.done();
  };

  /** Leave a print at a page point. `done` runs when the hand touches the wall. */
  Story.prototype.stamp = function (print) {
    print.ink = print.ink || (this.inkName || 'achiote');
    if (this.quiet || this.camera) { // no travelling: the print is simply there
      this._leave(print);
      this.wake();
      return;
    }
    if (this.queue.length < 3) this.queue.push(print);
    else this._leave(print);
    if (!this.stamping) this._work();
    this.wake();
  };

  /** The hand presses what is waiting, then goes back to what it was doing. */
  Story.prototype._work = function () {
    const self = this;
    if (!this.stamping) this.before = this.act;
    this.stamping = true;
    this.wait = 0;
    this.act = (function* () {
      while (self.queue.length) { self.pressing = self.queue.shift(); yield* self._press(self.pressing, true); }
      self.stamping = false;
      self.act = self.station === 'hero' && !self.second ? null : self.before;
    })();
  };

  /** Take a visitor's print off the wall, pressed or still waiting for the hand. Without `at`, all of them. */
  Story.prototype.forget = function (at) {
    const stays = (p) => !!at && p.at !== at;
    this.prints.mine = this.prints.mine.filter(stays);
    this.queue = this.queue.filter(stays);
    if (this.pressing && !stays(this.pressing)) { this.pressing = null; this.over = null; this._work(); }
    this.version++;
    this.wake();
  };

  // ── Frame ──────────────────────────────────────────────────────────────────

  Story.prototype._tick = function (now) {
    if (!this.running) return;
    this._raf = requestAnimationFrame(this._tick);
    const raw = (now - this.last) / 1000, dt = Math.min(0.05, raw);
    this.last = now;
    if (document.hidden) return;
    const top = global.scrollY, moved = top !== this.top;
    this.top = top;
    if (!this.camera) this._place(false);
    const alive = this._advance(dt);
    if (!moved && !alive && !this.dirty) { this.pace.n = 0; return; }
    if (this.dirty) this.dirty--;
    this._draw_(top);
    this._adapt(raw);
  };

  /** Move everything one step; false when the picture would be the same. */
  Story.prototype._advance = function (dt) {
    const h = this.h, before = this.version;
    this.time += dt;
    const auto = !this.paused && !this.quiet;
    if (this.act && (auto || this.stamping)) {
      this.wait -= dt;
      for (let guard = 0; this.wait <= 0 && this.act && guard < 6; guard++) {
        const act = this.act, step = act.next();
        if (step.done) { if (this.act === act) this.act = null; break; }
        this.wait += step.value;
      }
    }
    const t = this.camera ? this.camera : this._target();
    if (this.camera) t.rate = 22;
    if (this.over && this.over.tip && this.scene.points) { // aim with the fingertip
      const tip = this.scene.points[8], w = this.over.tip;
      t.x = h.x + (w[0] - tip[0]); t.y = h.y + (w[1] + tip[1]);
    }
    if (t.mirror !== h.mirror) { h.mirror = t.mirror; }
    const snap = this.quiet && !this.camera, k = snap ? 1 : 1 - Math.exp(-dt * t.rate), kr = snap ? 1 : 1 - Math.exp(-dt * t.rate * 1.1);
    // Spring on the page: it leaves with its text and arrives at the next station.
    const dx = t.x - h.x, dy = t.y - h.y;
    h.x += dx * k; h.y += dy * k; h.z += (t.z - h.z) * k; h.size += (t.size - h.size) * k; h.arm += ((t.arm || 0.03) - h.arm) * k;
    const lift = Math.min(1, Math.hypot(dx, dy) / (h.size * 2 || 1));
    h.rot = H.qmix(h.rot, t.rot, kr);
    H.mix(h.pose, t.pose, kr, h.pose);
    h.points += (t.points - h.points) * (snap ? 1 : 1 - Math.exp(-dt * 3.4));
    if (h.points < 0.01) h.points = 0;
    if (h.flow < 1) h.flow = Math.min(1, h.flow + dt / (this.stamping ? 0.34 : 0.85));
    this.lift = lift;
    // Paint dries in about half a minute, in steps, so a still page stops drawing.
    this.dry = (this.dry || 0) + dt;
    if (this.dry > 0.5 && auto) {
      const d = this.dry / 26;
      this.dry = 0;
      let any = false;
      ['set', 'mine', 'strokes'].forEach((g) => this.prints[g].forEach((p) => {
        if (p.wet > 0.02) { p.wet = Math.max(0, p.wet - d); any = true; }
      }));
      if (any) this.version++;
    }
    this.prints.strokes.forEach((p) => { if (p.fade) { p.alpha = Math.max(0.55, p.alpha - dt * 1.2); this.version++; if (p.alpha === 0.55) p.fade = false; } });
    // The lamp follows the pointer a little late.
    const lx = this.pointer.on ? this.pointer.x * this.vw : this.vw * 0.62, ly = this.pointer.on ? this.pointer.y * this.vh : this.vh * 0.3;
    const kl = 1 - Math.exp(-dt * 5), jump = Math.abs(lx - this.lamp.x) + Math.abs(ly - this.lamp.y);
    this.lamp.x += (lx - this.lamp.x) * kl; this.lamp.y += (ly - this.lamp.y) * kl;
    const near = h.y + h.size * 1.6 > this.top - this.margin && h.y - h.size * 1.6 < this.top + this.vh + this.margin;
    const moving = near && (auto || this.stamping || !!this.camera || Math.abs(dx) + Math.abs(dy) > 0.3 || h.flow < 1 || Math.abs(t.z - h.z) > 0.5 || this._turning(h, t));
    return moving || jump > 1 || this.version !== before;
  };

  Story.prototype._turning = function (h, t) {
    let d = 1 - Math.abs(h.rot[0] * t.rot[0] + h.rot[1] * t.rot[1] + h.rot[2] * t.rot[2] + h.rot[3] * t.rot[3]);
    for (let i = 0; i < t.pose.length; i += 3) d = Math.max(d, Math.abs(h.pose[i] - t.pose[i]));
    return d > 0.002;
  };

  Story.prototype.view = function (top) {
    const y = Math.max(0, Math.min(this.docH - this.ch, top - this.margin)), night = this.look.night;
    return {
      x: 0, y: y, w: this.cw, h: this.ch, eye: top + this.vh / 2, sun: DAY.sun, sunTint: DAY.sunTint,
      lamp: { x: this.lamp.x, y: top + this.lamp.y, z: night ? Math.max(this.vh, this.vw) * 0.34 : 210, power: night ? 0.16 : 0.5 * this.pointer.on },
      band: this.areas.band,
    };
  };

  Story.prototype._draw_ = function (top) {
    const v = this.view(top), h = this.h;
    this.canvas.style.transform = 'translateY(' + v.y + 'px)';
    const taken = this.prints.mine.some((p) => this.gap && Math.hypot(p.x - this.gap.x, p.y - this.gap.y) < this.gap.size * 0.4);
    const all = this.prints.set.filter((p) => !(p.blank && taken)).concat(this.prints.strokes, this.prints.mine);
    const flat = this.look.flat;
    let washes = this.areas.washes;
    if (this.station === 'play' && washes.some((w) => w.list)) { // where the list fades out under the stage, its lime does too
      const r = this._spotRect('play'), foot = r.cy + r.h / 2 + 22;
      washes = washes.map((w) => (w.list && w.y < foot ? { x: w.x, y: foot, w: w.w, h: Math.max(0, w.y + w.h - foot) } : w)).filter((w) => w.h > 0);
    }
    this.scene.render(v, all, washes, this.version, {
      x: h.x, y: h.y, z: h.z, size: h.size, rot: h.rot, pose: h.pose, mirror: h.mirror, arm: h.arm,
      inkA: this.inkA, inkB: this.inkB, flow: h.flow, wet: 1, points: h.points,
      pointInk: flat ? hex(this.look.wall) : null, pointRim: flat ? hex(this.look.ink) : null,
    });
    if (this.scene.points && (this.station === 've' || this.camera)) this.o.onRead(this.scene.points);
    if (!this.shown) { this.shown = true; this.o.onShown(); }
  };

  const STEP = 0.82, LEAST = 0.6, CALM = 8000;
  /**
   * Fewer pixels when the frames come late, more again when they have been on
   * time for a while. `s` = {scale, max}, `ms` = the last frame → true if the
   * scale changed. Frames also come late for reasons that fewer pixels do not
   * fix (power saving at 30 a second, a busy computer): if two steps down
   * change nothing, the scale goes back and that rhythm counts as on time.
   */
  function adapt(s, ms) {
    if (ms > 250) return false;
    s.mean = s.n ? s.mean * 0.94 + ms * 0.06 : ms;
    s.n = (s.n || 0) + 1;
    s.calm = (s.calm || 0) + ms;
    if (s.n < 50) return false;
    s.n = 0;
    if (s.mean > Math.max(21, (s.beat || 0) * 1.25)) {
      s.calm = 0;
      if (s.rose) s.patience = Math.min(120000, s.patience * 2); // that step up was too much: wait longer for the next
      s.rose = false;
      s.fall = s.fall || { scale: s.scale, mean: s.mean, steps: 0 };
      if (s.fall.steps >= 2 && s.mean > s.fall.mean * 0.9) {
        s.beat = s.mean;
        s.scale = s.fall.scale;
        s.fall = null;
        return true;
      }
      if (s.scale <= LEAST) { s.beat = s.mean; s.fall = null; return false; } // this is what the device gives
      s.fall.steps++;
      s.scale = Math.max(LEAST, s.scale * STEP);
      return true;
    }
    s.fall = null;
    s.rose = false;
    s.beat = Math.min(s.beat || s.mean, s.mean);
    s.patience = s.patience || CALM;
    if (s.scale >= s.max || s.calm < s.patience) return false;
    s.calm = 0;
    s.rose = true;
    s.scale = Math.min(s.max, s.scale / STEP);
    return true;
  }
  Story.prototype._adapt = function (raw) {
    if (!adapt(this.pace, raw * 1000)) return;
    this.scale = this.pace.scale;
    this.scene.resize(this.cw, this.ch, this.scale);
  };

  global.HO.LandingStory = { Story: Story, SPOTS: SPOTS, LOOKS: LOOKS, INK: INK, OWN_COUNT: OWN_COUNT, mural: mural, row: row, seeded: seeded, adapt: adapt };
})(window);
