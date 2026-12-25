// Landing page (REQ-025): reading preferences, stored prints, and the 3D hand —
// its signs must be the ones the Aula recognizes, with the Aula's own engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '../..');
const js = (name) => require(path.join(ROOT, 'app/static/js', name));
const L = js('landing.js');
const H = js('landing-hand.js');
const Hands = js('ho-hands.js');
const S = js('ho-signs.js');
const CATALOG = require(path.join(ROOT, 'app/content/lsec/catalog.json'));

const SIGNS = ['num_1', 'num_2', 'num_4', 'num_5', 'i', 'l', 'r', 's', 'u', 'v', 'w', 'y'];

// Skeleton in hand.bin: 16-byte header, then 25 joints × 7 floats (scripts/landing/build_hand.py).
const bin = fs.readFileSync(path.join(ROOT, 'app/static/landing/hand.bin'));
const rig = H.createRig(new Float32Array(bin.buffer.slice(bin.byteOffset + 16, bin.byteOffset + 16 + 25 * 28)));
/** The 21 points a camera would see (x right, y down, 0–1) of the 3D hand in a pose. */
const seen = (pose, mirror) => H.landmarks(H.solve(rig, pose)).map(([x, y, z]) => ({ x: (mirror ? -x : x) * 3 + 0.5, y: -y * 3 + 0.5, z: -z * 3 }));

// ── «A tu manera» ────────────────────────────────────────────────────────────

test('preferences: anything missing or unknown falls back to the first option', () => {
  const plain = { contraste: 'auto', letra: 'sitio', tamano: '100', espacio: 'normal', movimiento: 'auto' };
  assert.deepEqual(L.cleanView(null), plain);
  assert.deepEqual(L.cleanView({ contraste: 'fucsia', letra: 7, otro: 'x' }), plain);
  assert.deepEqual(L.cleanView({ contraste: 'suave', tamano: 130 }), Object.assign({}, plain, { contraste: 'suave', tamano: '130' }));
});

test('automatic contrast follows the computer: more contrast wins over dark', () => {
  assert.equal(L.effectiveLook('auto', false, false), 'claro');
  assert.equal(L.effectiveLook('auto', true, false), 'oscuro');
  assert.equal(L.effectiveLook('auto', false, true), 'contraste-claro');
  assert.equal(L.effectiveLook('auto', true, true), 'contraste-oscuro');
  assert.equal(L.effectiveLook('suave', true, true), 'suave');
});

test('the inline script of the page knows the same preferences', () => {
  const html = fs.readFileSync(path.join(ROOT, 'app/static/index.html'), 'utf8');
  const inline = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const run = (stored) => {
    const set = {};
    const root = { dataset: set, classList: { add() {} }, setAttribute(k, v) { set[k.replace(/^data-/, '')] = v; } };
    new Function('document', 'localStorage', inline)({ documentElement: root }, { getItem: (k) => (k === 'maki.vista' ? stored : null) });
    return set;
  };
  const chosen = { contraste: 'contraste-oscuro', letra: 'opendyslexic', tamano: '150', espacio: 'amplio', movimiento: 'quieto' };
  const got = run(JSON.stringify(chosen));
  Object.keys(chosen).forEach((k) => assert.equal(got[k], chosen[k], k));
  assert.doesNotThrow(() => run('{roto'));
});

// ── Prints ───────────────────────────────────────────────────────────────────

const PRINT = { s: 'mural', x: 0.5, y: 0.5, k: 0.2, r: 0.1, c: 'anil' };

test('stored prints: only ours, only the latest twelve', () => {
  assert.deepEqual(L.cleanPrints(null), []);
  assert.deepEqual(L.cleanPrints([PRINT, null, { s: 'mural' }, Object.assign({}, PRINT, { x: 7 }), Object.assign({}, PRINT, { c: 'url(x)' }), Object.assign({}, PRINT, { s: '"><img' })]), [PRINT]);
  const inGap = Object.assign({}, PRINT, { s: 'lp-gap' });
  assert.deepEqual(L.cleanPrints([inGap]), [inGap]);
  assert.equal(L.cleanPrints(Array.from({ length: 40 }, () => PRINT)).length, L.MAX_PRINTS);
});

test('stored prints: a shape has 21 points or the print is dropped', () => {
  const p = Array.from({ length: 42 }, () => 0.1);
  assert.equal(L.cleanPrints([Object.assign({}, PRINT, { p })]).length, 1);
  assert.equal(L.cleanPrints([Object.assign({}, PRINT, { p: p.slice(1) })]).length, 0);
  assert.equal(L.cleanPrints([Object.assign({}, PRINT, { p: p.slice(1).concat(NaN) })]).length, 0);
});

test('without the 3D scene, a camera print keeps the shape of that hand', () => {
  const mark = (v) => L.ownMark(H.printFrom(H.variant(H.printOf(rig), v).points).points.flat());
  const one = mark({ len: [1, 1, 1, 1, 1] }), short = mark({ len: [1, 0.36, 1, 1, 1] });
  assert.notEqual(one, short);
  assert.doesNotMatch(one + short, /NaN|undefined/);
});

test('a print from the camera is upright, centred on the palm and one hand long', () => {
  const pts = seen(H.POSES.flat).map((p) => [p.x, -p.y]);
  for (const turn of [0, 0.7, -2.5]) {
    const c = Math.cos(turn), s = Math.sin(turn);
    const own = H.printFrom(pts.map(([x, y]) => [(x * c - y * s) * 340 + 90, (x * s + y * c) * 340 - 20]));
    assert.equal(own.points.length, 21);
    const [wrist, middle] = [own.points[0], own.points[12]];
    assert.ok(middle[1] - wrist[1] > 0.8 && middle[1] - wrist[1] < 1.15, `length ${middle[1] - wrist[1]}`);
    assert.ok(Math.abs(own.points[9][0] - wrist[0]) < 0.02, 'the palm points up');
  }
});

test('after a print it says how many there are, or that the oldest one gave its place', () => {
  assert.equal(L.printText(1, false), 'Listo. Tu mano ya está en la pared.');
  assert.match(L.printText(12, false), /Llevas 12 huellas/);
  assert.match(L.printText(12, true), /guarda 12 .*reemplaza a la más antigua/);
});

// ── What the hand does (landing-story.js needs the browser's `window`) ───────

const story = (() => {
  const window = { HO: { LandingHand: H, LandingScene: { hex: () => [0, 0, 0] } } };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app/static/js/landing-story.js'), 'utf8'), { window: window, Math: Math });
  return window.HO.LandingStory;
})();
/** A Story without canvas: only its lists, and a scene that notes which tiles it paints. */
function wall() {
  const s = Object.create(story.Story.prototype);
  const baked = [];
  Object.assign(s, { scene: { bakeTile: (tile) => baked.push(tile) }, prints: { set: [], mine: [], strokes: [] }, queue: [], version: 0, look: {}, station: 'gap', act: null, h: {}, baked: baked, wake() {} });
  return s;
}
const plain = (v) => JSON.parse(JSON.stringify(v)); // arrays of the other context

test('every stored print with its own shape has its own tile', () => {
  assert.equal(story.OWN_COUNT, L.MAX_PRINTS);
  const s = wall(), shape = { points: [], radius: [] };
  const leave = (at) => s.prints.mine.push({ at: at, tile: s.bakeOwn(shape) });
  const places = Array.from({ length: L.MAX_PRINTS + 1 }, (_, i) => ({ n: i }));
  places.slice(0, -1).forEach(leave);
  assert.equal(new Set(s.prints.mine.map((p) => p.tile)).size, L.MAX_PRINTS);
  const tiles = atlasTiles();
  assert.ok(s.baked.every((t) => t > 12 && t < tiles), 'inside the atlas, away from the mural and the brush');
  // One more: only the tile of the one that leaves is painted again.
  const before = plain(s.prints.mine.map((p) => p.tile));
  s.forget(places[0]);
  leave(places[12]);
  assert.deepEqual(plain(s.prints.mine.map((p) => p.tile)), before.slice(1).concat(before[0]));
});
function atlasTiles() {
  const side = Number(/const ATLAS = (\d+);/.exec(fs.readFileSync(path.join(ROOT, 'app/static/js/landing-scene.js'), 'utf8'))[1]);
  return side * side;
}

test('forgetting the prints also forgets the ones the hand has not pressed yet', () => {
  const s = wall();
  s._press = function* () { yield 1; };
  s.ink = () => [0, 0, 0];
  s._settle = () => {};
  ['a', 'b', 'c'].forEach((at) => s.stamp({ at: at }));
  s.act.next(); // the hand is on its way with the first one
  assert.equal(s.pressing.at, 'a');
  assert.equal(s.queue.length, 2);
  s.forget();
  s.act.next();
  assert.equal(s.stamping, false);
  s._flush(); // the page changes of station: nothing may appear now
  assert.deepEqual(plain(s.prints.mine), []);
});

/** Runs `seconds` with a device that needs `cost(scale)` ms per frame, on a screen of `beat` ms. */
function run(s, seconds, cost, beat) {
  for (let t = 0; t < seconds * 1000;) {
    const ms = Math.max(1, Math.ceil(cost(s.scale) / beat)) * beat;
    story.adapt(s, ms);
    t += ms;
  }
  return s.scale;
}

test('resolution: goes down when drawing is slow and comes back when it is not', () => {
  const s = { scale: 1.5, max: 1.5 };
  assert.ok(run(s, 10, (k) => 30 * k * k, 16.7) < 0.8, 'busy: fewer pixels');
  assert.equal(run(s, 60, (k) => 5 * k * k, 16.7), 1.5, 'free again: as sharp as at the beginning');
});

test('resolution: a steady 30 frames per second is not a reason to blur the hand', () => {
  const s = { scale: 1, max: 1 };
  assert.equal(run(s, 15, () => 5, 33.4), 1);
  let least = 1;
  for (let i = 0; i < 60; i++) least = Math.min(least, run(s, 1, () => 5, 33.4));
  assert.equal(least, 1, 'and it is not tried again');
  // Also when the power saving starts while it was already low.
  const low = { scale: 0.6, max: 1 };
  assert.equal(run(low, 60, () => 5, 33.4), 1);
});

test('resolution: a slow device settles instead of going up and down', () => {
  const s = { scale: 1.75, max: 1.75 };
  run(s, 60, (k) => 20 * k * k, 16.7);
  let changes = 0, was = s.scale;
  for (let i = 0; i < 1200; i++) { run(s, 0.1, (k) => 20 * k * k, 16.7); if (s.scale !== was) { changes++; was = s.scale; } }
  assert.ok(changes <= 6, changes + ' changes in two minutes');
});

test('the mural has hands of several sizes and with fewer fingers', () => {
  const base = H.printOf(rig);
  const spans = H.PEOPLE.map((p) => H.variant(base, p)).map((v) => Math.max(...v.points.map((q) => q[1])));
  assert.equal(H.PEOPLE.length, 12);
  assert.ok(new Set(spans.map((v) => v.toFixed(2))).size > 5);
  assert.ok(H.PEOPLE.some((p) => (p.len || []).includes(0) || (p.len || []).some((v) => v < 0.5)), 'a hand with a shorter or missing finger');
});

// ── The 3D hand signs what the catalog says ──────────────────────────────────

for (const id of SIGNS) {
  test(`3D sign ${id}: the Aula recognizes it, with either hand`, () => {
    const sign = CATALOG.signs.find((s) => s.id === id);
    assert.ok(sign && sign.handshape, 'in the catalog, with a handshape');
    for (const [mirror, handedness] of [[false, 'Right'], [true, 'Left']]) {
      const features = S.features({ handedness, aspect: 1, landmarks: seen(H.POSES[id], mirror) });
      const { score } = S.scoreSpec(features, sign.handshape);
      assert.ok(score >= 0.95, `${handedness}: ${score.toFixed(2)}`);
    }
  });
}

test('chapters: the hand really shows 1, 2, 3, 4 and 5 fingers', () => {
  const up = (pose) => Object.values(Hands.fingerStates(seen(pose))).filter((v) => v === true).length;
  assert.deepEqual(['fist', 'one', 'two', 'three', 'four', 'five'].map((k) => up(H.POSES[k])), [0, 1, 2, 3, 4, 5]);
});

test('copying a person: measured points → skeleton → the same points', () => {
  for (const name of ['flat', 'fist', 'l', 'y']) {
    const target = H.landmarks(H.solve(rig, H.POSES[name])).map((p) => H.qrot(H.qeuler(20, -35, 12), p));
    const copy = H.fromLandmarks(rig, target);
    const got = H.landmarks(H.solve(rig, copy.pose)).map((p) => H.qrot(copy.rot, p));
    const w = [0, 1, 2].map((i) => target[0][i] - got[0][i]);
    const worst = Math.max(...got.map((p, i) => Math.hypot(...[0, 1, 2].map((k) => p[k] + w[k] - target[i][k]))));
    assert.ok(worst < 0.004, `${name}: ${(worst * 1000).toFixed(1)} mm`);
  }
});
