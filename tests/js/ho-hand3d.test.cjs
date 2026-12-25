/**
 * The 3D hand as a teaching aid (ho-hand3d.js): every sign it demonstrates is
 * signed, with both hands, in front of the Aula's own recognizer; its fingers
 * touch where the catalog says they touch; and nothing it does on screen looks
 * like another sign.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const STATIC = path.join(__dirname, '../../app/static');
const H = require(path.join(STATIC, 'js/landing-hand.js'));
const S = require(path.join(STATIC, 'js/ho-signs.js'));
const C = require(path.join(STATIC, 'js/ho-curriculum.js'));
const M = require(path.join(STATIC, 'js/ho-hand3d.js'));
const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../../app/content/lsec/catalog.json'), 'utf8'));
const byId = Object.fromEntries(catalog.signs.map((s) => [s.id, s]));

const bin = fs.readFileSync(path.join(STATIC, 'landing/hand.bin'));
const rig = H.createRig(new Float32Array(bin.buffer.slice(bin.byteOffset + 16, bin.byteOffset + 16 + 25 * 7 * 4)));
const poses = M.posesFor(H);

/** The posture as the camera's detector would report it. */
function seen(pose, rot, left) {
  const landmarks = H.landmarks(H.solve(rig, pose)).map((p) => H.qrot(rot, p))
    .map(([x, y, z]) => ({ x: (left ? -x : x) * 3 + 0.5, y: -y * 3 + 0.5, z: -z * 3 }));
  return { handedness: left ? 'Left' : 'Right', aspect: 1, landmarks, confidence: 1 };
}
const demo = (id) => M.DEMOS.lsec[id];

test('the hand only demonstrates what the catalog describes', () => {
  Object.keys(M.DEMOS.lsec).forEach((id) => assert.ok(M.canShow(byId[id], 'lsec'), id));
  for (const s of catalog.signs) {
    if (!s.handshape || s.kind !== 'static') assert.equal(M.canShow(s, 'lsec'), false, s.id);
  }
  for (const id of ['num_3', 'h', 'g', 'j', 'hola', 'num_10']) assert.equal(M.canShow(byId[id], 'lsec'), false, id);
  assert.equal(M.canShow(byId.a, 'asl'), false, 'another language');
  assert.equal(M.canShow(undefined, 'lsec'), false);
});

for (const id of Object.keys(M.DEMOS.lsec)) {
  test(`«${id}» on the 3D hand is accepted by the Aula, right and left`, () => {
    const rec = new S.SignRecognizer({ catalog, templates: [] });
    const rot = H.qeuler(...demo(id).rot);
    for (const left of [false, true]) {
      const r = rec.verify([seen(poses[id], rot, left)], id);
      assert.ok(r.ok, `${id} ${left ? 'left' : 'right'}: ${r.feedback}`);
      assert.ok(r.score >= 0.9, `${id} ${left ? 'left' : 'right'}: ${r.score.toFixed(3)}`);
      assert.equal(r.rank, 0, `${id}: it looks more like ${r.best.sign_id}`);
    }
  });

  test(`«${id}»: its four pictures exist`, () => {
    for (const yaw of [0, 90, 180, -90]) assert.ok(fs.existsSync(path.join(STATIC, '..', M.still(id, yaw))), M.still(id, yaw));
  });
}

// ── What the catalog says about contacts, measured on the hand's own skin ────

const page = { HO: { LandingHand: H } };
vm.runInNewContext(fs.readFileSync(path.join(STATIC, 'js/landing-scene.js'), 'utf8'), { window: page, document: {}, console });
const mesh = page.HO.LandingScene.parseHand(new Uint8Array(bin).buffer);

/** Skin of a finger (0 thumb … 4 little finger) from its bone `from` (0 knuckle … 2 tip) up, in a posture. */
function skin(solved, finger, from) {
  const f = new Float32Array(mesh.vertices), b = new Uint8Array(mesh.vertices), out = [];
  const rest = H.solve(rig, H.makePose({})), bones = H.FINGERS[finger].slice(from), { add, sub, scale } = H.vec;
  for (let o = 0; o < b.length; o += 32) {
    const w = [0, 1, 2, 3].map((k) => [b[o + 24 + k], b[o + 28 + k] / 255]);
    if (!bones.includes(w.reduce((x, y) => (y[1] > x[1] ? y : x))[0])) continue;
    const at = [f[o / 4], f[o / 4 + 1], f[o / 4 + 2]];
    out.push(w.reduce((p, [j, k]) => {
      const [x, y, z, s] = rest.rot[j];
      return add(p, scale(add(H.qrot(solved.rot[j], H.qrot([-x, -y, -z, s], sub(at, rest.pos[j]))), solved.pos[j]), k));
    }, [0, 0, 0]));
  }
  return out;
}
/** Millimetres between two fingers' skins (points of the mesh, about 2 mm apart). */
function gap(solved, a, fromA, b, fromB) {
  const B = skin(solved, b, fromB);
  return 1000 * Math.min(...skin(solved, a, fromA).map((p) => Math.min(...B.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))));
}
const [INDEX, MIDDLE, RING, LITTLE] = [1, 2, 3, 4];

test('the thumb touches what the catalog says: tips (D, E, F, O), side of the index (A) and closed fingers', () => {
  const tips = { d: [MIDDLE, RING, LITTLE], e: [INDEX, MIDDLE, RING, LITTLE], f: [INDEX], o: [INDEX, MIDDLE, RING, LITTLE] };
  for (const id in tips) {
    const s = H.solve(rig, poses[id]);
    // The little finger of the O stays 6 mm away: closer, this skeleton bends it unlike a hand.
    tips[id].forEach((f) => { const d = gap(s, 0, id === 'e' ? 1 : 2, f, 2); assert.ok(d < (id === 'o' && f === LITTLE ? 7 : 3), `${id}, finger ${f}: ${d.toFixed(1)} mm`); });
  }
  const over = { a: INDEX, i: INDEX, s: INDEX, x: MIDDLE, num_1: MIDDLE, r: RING, u: RING, v: RING, num_2: RING, w: LITTLE };
  for (const id in over) { const d = gap(H.solve(rig, poses[id]), 0, 1, over[id], 1); assert.ok(d < 3, `${id}: ${d.toFixed(1)} mm`); }
});

test('A: the thumb lies straight along the index, it does not stand over the fist', () => {
  const p = H.landmarks(H.solve(rig, poses.a));
  assert.ok(p[4][1] - p[5][1] < 0.01, 'tip level with the knuckles');
});

test('B and U: straight fingers, together to the tip', () => {
  const pairs = { b: [[INDEX, MIDDLE], [MIDDLE, RING], [RING, LITTLE]], u: [[INDEX, MIDDLE]] };
  for (const id in pairs) {
    const s = H.solve(rig, poses[id]);
    pairs[id].forEach(([a, b]) => { const d = gap(s, a, 1, b, 1); assert.ok(d < 3, `${id} ${a}-${b}: ${d.toFixed(1)} mm`); });
  }
});

// ── What is on screen, frame by frame ────────────────────────────────────────

/** The real box over a scene that only takes note of what it is asked to draw. */
async function screen() {
  const frames = [], clock = { now: 0, next: null };
  const element = () => ({ style: {}, setAttribute() {}, addEventListener() {}, append() {}, remove() {}, clientWidth: 300, clientHeight: 300, getContext: () => ({ getParameter: () => 'GPU', getExtension: () => null }) });
  const w = { HO: { LandingHand: H, LandingScene: {
    hex: () => [0, 0, 0], parseHand: () => mesh,
    Scene: class {
      constructor() { Object.assign(this, { rig, width: 300, height: 300 }); }
      async ready() { return this; }
      setLook() {}
      resize() {}
      render(...a) { frames.push(a[4]); }
    },
  } }, matchMedia: () => ({ matches: false, addEventListener() {} }), devicePixelRatio: 1 };
  vm.runInNewContext(fs.readFileSync(path.join(STATIC, 'js/ho-hand3d.js'), 'utf8'), {
    window: w, document: { createElement: element, head: { append() {} } }, console, performance: { now: () => clock.now }, setTimeout,
    fetch: async () => ({ ok: true, arrayBuffer: async () => new Uint8Array(bin).buffer }),
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (f) => { clock.next = f; return 1; }, cancelAnimationFrame: () => { clock.next = null; }, localStorage: { getItem: () => null },
  });
  const box = w.HO.Hand3D.create(element(), {});
  await box.ready;
  assert.ok(box.live);
  return { box, frames, run(ms) { for (const end = clock.now + ms; clock.now < end;) { clock.now += 1000 / 30; const f = clock.next; clock.next = null; if (f) f(clock.now); } } };
}

test('no movement of the hand looks like another sign: changing sign, correcting and showing its sides', async () => {
  const rec = new S.SignRecognizer({ catalog, templates: [] }), signs = Object.keys(M.DEMOS.lsec);
  const still = catalog.signs.filter((s) => s.kind === 'static' && s.handshape).map((s) => s.id);
  const reads = (pose, rot, mirror) => {
    const landmarks = H.landmarks(H.solve(rig, pose)).map(([x, y, z]) => H.qrot(rot, [mirror ? -x : x, y, z])).map(([x, y, z]) => ({ x: x * 3 + 0.5, y: -y * 3 + 0.5, z: -z * 3 }));
    return still.filter((id) => rec.verify([{ handedness: mirror ? 'Left' : 'Right', aspect: 1, landmarks, confidence: 1 }], id).ok);
  };
  const { box, frames, run } = await screen();
  let checked = 0;
  for (const side of ['right', 'left']) {
    for (const id of signs) {
      // Two signs that the Aula takes for the same one (V and 2) are not a mistake of the hand.
      const own = reads(poses[id], H.qeuler(...demo(id).rot), false);
      for (const before of signs.filter((s) => s !== id)) {
        box.show({ sign: before, side, yaw: 0 });
        run(200);
        frames.length = 0;
        box.show({ sign: id });
        run(before === signs[0] || before === signs[1] ? 700 : 100);
        if (before === signs[0] || before === signs[1]) {
          Object.keys(byId[id].handshape).filter((k) => k in { index: 1, middle: 1, ring: 1, pinky: 1, thumb: 1 }).forEach((k) => { box.fix({ keys: [k], shape: byId[id].handshape }); run(400); });
          box.fix(null);
          box.sides();
          run(3500);
        }
        assert.ok(frames.length > 0, `${before} → ${id}: nothing was drawn`);
        const seenRot = new Set();
        frames.forEach((f) => {
          const key = Array.from(f.rot, (v) => v.toFixed(2)).join() + (f.pose === box.poses[id]);
          if (seenRot.has(key)) return;
          seenRot.add(key);
          checked++;
          const other = reads(f.pose, f.rot, f.mirror).filter((s) => !own.includes(s));
          assert.deepEqual(other, [], `«${id}» after «${before}» looks like ${other}`);
        });
      }
    }
  }
  assert.ok(checked > 1000, `${checked} frames`);
});

test('every correction of the recognizer paints a finger or turns the hand', () => {
  for (const id of Object.keys(M.DEMOS.lsec)) {
    const shape = byId[id].handshape;
    const f = S.features(seen(poses.flat, H.qeuler(0, 0, 0), false));
    for (const c of S.scoreSpec(f, shape).checks) {
      const fingers = M.fingersOf(c.key, shape);
      if (['palm', 'fingers'].includes(c.key)) assert.deepEqual(fingers, []);
      else assert.ok(fingers.length > 0, `${id}: ${c.key}`);
      assert.ok(M.markText([c.key], shape), c.key);
    }
  }
});

test('the verifier says which check each message comes from', () => {
  const v = new C.HoldVerifier({ recognizer: new S.SignRecognizer({ catalog, templates: [] }), signId: 'a', holdMs: 300 });
  const wrong = H.makePose(Object.assign({}, M.SPECS.a, { i: [2, 10, 10, 5] })), rot = H.qeuler(...demo('a').rot);
  const st = v.update([seen(wrong, rot, false)], 0);
  assert.deepEqual(st.fix, ['index']);
  assert.equal(st.feedback.length, 1);
  assert.deepEqual(v.update([seen(poses.a, rot, false)], 40).fix, []);
});

test('the side of the hand changes only once it lasts', () => {
  const s = new M.Steady(400);
  assert.equal(s.update('left', 0), '');
  assert.equal(s.update('', 100), '');
  assert.equal(s.update('left', 200), '');
  assert.equal(s.update('left', 600), 'left');
});

test('a correction is painted at 400 ms, holds through the tremble of the points and goes away', () => {
  const s = new M.Held(400), at = (keys, t, right) => s.update(keys, t, right).join();
  for (let t = 0; t < 400; t += 40) assert.equal(at(['index'], t), '', `${t} ms`);
  assert.equal(at(['index'], 400), 'index');
  // Other fingers come and go, one frame in three without it: still painted, and only it.
  for (let i = 1; i <= 75; i++) assert.equal(at(i % 3 ? ['index'] : ['ring'], 400 + i * 40), 'index', `frame ${i}`);
  assert.equal(at([], 3800), 'index');
  let t = 3800;
  while (at([], t) && t < 9000) t += 40;
  assert.ok(t - 3360 <= 1200, `without the mistake it went away in ${t - 3360} ms`);
  // Once the sign is right it goes away at the usual pace.
  const r = new M.Held(400);
  for (let k = 0; k <= 400; k += 40) r.update(['index'], k);
  for (let k = 440; k < 800; k += 40) r.update([], k, true);
  assert.equal(r.update([], 800, true).join(), '');
});

test('texts and pictures by turn', () => {
  assert.equal(M.still('a', 0), '/static/hand3d/sign-a.webp');
  assert.equal(M.still('a', 90), '/static/hand3d/sign-a-lado.webp');
  assert.equal(M.still('a', -90), '/static/hand3d/sign-a-otro-lado.webp');
  assert.equal(M.still('a', 180), '/static/hand3d/sign-a-detras.webp');
  assert.equal(M.still('a', -180), '/static/hand3d/sign-a-detras.webp');
  assert.equal(M.yawText(0), 'De frente');
  assert.equal(M.yawText(180), 'Por detrás');
  assert.match(M.mirrorText(0), /tu mano derecha está a la derecha/);
  assert.match(M.mirrorText(180), /el pulgar te queda al otro lado/);
  assert.equal(M.markText(['touch:thumb_tip-index_tip']), 'Corrige: pulgar e índice');
  assert.equal(M.markText([]), '');
});
