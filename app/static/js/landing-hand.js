/**
 * HandsOnEdu — the landing page's hand, without drawing (REQ-025)
 *
 * Skeleton, poses and hand prints of the 3D hand, free of DOM and WebGL so
 * `node --test` covers them (tests/js/landing.test.cjs checks every sign pose
 * with the Aula's own recognizer, ho-signs.js).
 *
 * - A pose is one local rotation per joint of the WebXR skeleton (25 joints,
 *   quaternions xyzw): the authored poses and the one copied from the camera
 *   share that shape, so any of them blends into any other.
 * - Axes of the page: +X right, +Y up, +Z out of the wall towards the reader.
 *   At rest the hand is a right hand, fingers up, palm to the reader. Units:
 *   metres in the skeleton; `HAND` is wrist → middle fingertip.
 */
(function (global) {
  'use strict';

  const JOINTS = 25;
  const HAND = 0.178;
  // Parent of each joint: wrist, thumb ×4 (metacarpal, proximal, distal, tip),
  // then index, middle, ring and little finger ×5 (… intermediate …).
  const PARENT = [-1, 0, 1, 2, 3, 0, 5, 6, 7, 8, 0, 10, 11, 12, 13, 0, 15, 16, 17, 18, 0, 20, 21, 22, 23];
  // MediaPipe landmark (0–20) → joint. The four metacarpals have no landmark.
  const LANDMARK = [0, 1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 19, 21, 22, 23, 24];
  const BONES = [
    [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [0, 17], [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20],
  ];

  // ── Vectors and quaternions ────────────────────────────────────────────────
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = (a) => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };

  function qmul(a, b) {
    return [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
  }
  const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];
  function qrot(q, v) {
    const t = scale(cross(q, v), 2);
    return add(add(v, scale(t, q[3])), cross(q, t));
  }
  function qaxis(x, y, z, deg) {
    const h = (deg * Math.PI) / 360, s = Math.sin(h);
    return [x * s, y * s, z * s, Math.cos(h)];
  }
  /** Rotation about x, then y, then z of the parent frame, in degrees. */
  function qeuler(x, y, z) {
    return qmul(qaxis(0, 0, 1, z || 0), qmul(qaxis(0, 1, 0, y || 0), qaxis(1, 0, 0, x || 0)));
  }
  function qnorm(q) {
    const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
  }
  function qmix(a, b, k) {
    const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -k : k;
    return qnorm([a[0] * (1 - k) + b[0] * s, a[1] * (1 - k) + b[1] * s, a[2] * (1 - k) + b[2] * s, a[3] * (1 - k) + b[3] * s]);
  }
  /** Shortest rotation that takes direction a to direction b. */
  function qarc(a, b) {
    const u = unit(a), v = unit(b), d = dot(u, v);
    if (d < -0.9999) return qaxis(...unit(Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0])), 180);
    const c = cross(u, v);
    return qnorm([c[0], c[1], c[2], 1 + d]);
  }
  /** Rotation whose columns are the orthonormal axes x, y, z. */
  function qbasis(x, y, z) {
    const t = x[0] + y[1] + z[2];
    if (t > 0) return qnorm([y[2] - z[1], z[0] - x[2], x[1] - y[0], 1 + t]);
    if (x[0] > y[1] && x[0] > z[2]) return qnorm([1 + x[0] - y[1] - z[2], y[0] + x[1], z[0] + x[2], y[2] - z[1]]);
    if (y[1] > z[2]) return qnorm([y[0] + x[1], 1 - x[0] + y[1] - z[2], z[1] + y[2], z[0] - x[2]]);
    return qnorm([z[0] + x[2], z[1] + y[2], 1 - x[0] - y[1] + z[2], x[1] - y[0]]);
  }

  // ── Skeleton ───────────────────────────────────────────────────────────────

  /** `rest`: 25 × [x, y, z, qx, qy, qz, qw] from hand.bin. */
  function createRig(rest) {
    const pos = [], rot = [], local = [];
    for (let i = 0; i < JOINTS; i++) {
      const r = Array.from(rest.slice(i * 7, i * 7 + 7));
      pos.push(r.slice(0, 3));
      rot.push(qnorm(r.slice(3)));
    }
    for (let i = 0; i < JOINTS; i++) {
      const p = PARENT[i];
      if (p < 0) { local.push({ t: pos[i], q: rot[i] }); continue; }
      const inv = qinv(rot[p]);
      local.push({ t: qrot(inv, sub(pos[i], pos[p])), q: qmul(inv, rot[i]) });
    }
    return { pos: pos, rot: rot, local: local };
  }

  /** Forward kinematics → {pos: [xyz]×25, rot: [quaternion]×25}, wrist where it rests. */
  function solve(rig, pose) {
    const pos = [], rot = [];
    for (let i = 0; i < JOINTS; i++) {
      const p = PARENT[i], l = rig.local[i];
      const turn = [pose[i * 4], pose[i * 4 + 1], pose[i * 4 + 2], pose[i * 4 + 3]];
      pos.push(p < 0 ? l.t : add(pos[p], qrot(rot[p], l.t)));
      rot.push(qmul(p < 0 ? l.q : qmul(rot[p], l.q), turn));
    }
    return { pos: pos, rot: rot };
  }

  const landmarks = (solved) => LANDMARK.map((j) => solved.pos[j]);

  function mix(a, b, k, out) {
    const o = out || new Float32Array(JOINTS * 4);
    for (let i = 0; i < JOINTS * 4; i += 4) {
      const s = a[i] * b[i] + a[i + 1] * b[i + 1] + a[i + 2] * b[i + 2] + a[i + 3] * b[i + 3] < 0 ? -k : k;
      let n = 0;
      for (let c = 0; c < 4; c++) { const v = a[i + c] * (1 - k) + b[i + c] * s; o[i + c] = v; n += v * v; }
      n = Math.sqrt(n) || 1;
      for (let c = 0; c < 4; c++) o[i + c] /= n;
    }
    return o;
  }

  // ── Authored poses ─────────────────────────────────────────────────────────
  // Fingers: [spread, base, middle, distal] in degrees (flexion > 0 closes;
  // spread > 0 moves towards the thumb). Thumb: [towards the palm, up along the
  // index, roll, middle joint, last joint].

  function makePose(spec) {
    const out = new Float32Array(JOINTS * 4);
    for (let i = 0; i < JOINTS; i++) out[i * 4 + 3] = 1;
    const put = (joint, q) => out.set(q, joint * 4);
    const t = spec.t || [0, 0, 0, 0, 0];
    put(1, qmul(qaxis(0, 1, 0, t[1]), qmul(qaxis(1, 0, 0, -t[0]), qaxis(0, 0, 1, t[2]))));
    put(2, qaxis(1, 0, 0, -t[3]));
    put(3, qaxis(1, 0, 0, -t[4]));
    ['i', 'm', 'r', 'p'].forEach((f, k) => {
      const v = spec[f] || [0, 0, 0, 0], base = 6 + k * 5;
      put(base, qmul(qaxis(0, 1, 0, v[0]), qaxis(1, 0, 0, -v[1])));
      put(base + 1, qaxis(1, 0, 0, -v[2]));
      put(base + 2, qaxis(1, 0, 0, -v[3]));
    });
    return out;
  }

  const UP = [0, 2, 3, 2];
  const DOWN = { i: [2, 82, 100, 58], m: [0, 84, 102, 58], r: [-2, 82, 102, 58], p: [-6, 78, 98, 58] };
  const TUCK = [38, 34, -18, 34, 42];

  const SPECS = {
    rest: { t: [6, 4, 0, 10, 12], i: [0, 12, 16, 8], m: [0, 16, 20, 10], r: [0, 20, 24, 12], p: [0, 22, 26, 12] },
    flat: { t: [-4, 0, 0, 0, 0], i: [1, 0, 0, 0], m: [0, 0, 0, 0], r: [-1, 0, 0, 0], p: [-3, 0, 0, 0] },
    fist: { t: TUCK, i: DOWN.i, m: DOWN.m, r: DOWN.r, p: DOWN.p },
    one: { t: TUCK, i: UP, m: DOWN.m, r: DOWN.r, p: DOWN.p },
    two: { t: TUCK, i: [7, 2, 3, 2], m: [-5, 2, 3, 2], r: DOWN.r, p: DOWN.p },
    three: { t: [46, 30, -18, 40, 50], i: [7, 2, 3, 2], m: [0, 2, 3, 2], r: [-5, 2, 3, 2], p: DOWN.p },
    four: { t: [46, 26, -18, 44, 50], i: [7, 2, 3, 2], m: [1, 2, 3, 2], r: [-3, 2, 3, 2], p: [-9, 2, 3, 2] },
    care: { t: [14, 8, 0, 8, 10], i: [3, 24, 20, 10], m: [1, 26, 20, 10], r: [-1, 28, 20, 10], p: [-3, 30, 22, 10] }, // a roof
    five: { t: [-6, 0, 0, -4, -6], i: [6, 0, 0, 0], m: [1, 0, 0, 0], r: [-4, 0, 0, 0], p: [-10, 0, 0, 0] },
  };

  // Signs of the catalog (app/content/lsec/catalog.json) that the page can show:
  // those with a handshape that the Aula recognizes without recordings.
  Object.assign(SPECS, {
    num_1: SPECS.one, num_2: SPECS.two, num_4: SPECS.four, num_5: SPECS.five,
    i: { t: TUCK, i: DOWN.i, m: DOWN.m, r: DOWN.r, p: [-4, 2, 3, 2] },
    l: { t: [-12, -12, 0, -6, -8], i: [2, 2, 3, 2], m: DOWN.m, r: DOWN.r, p: DOWN.p },
    r: { t: TUCK, i: [-14, 14, 6, 4], m: [12, 0, 2, 2], r: DOWN.r, p: DOWN.p }, // crossed enough for MediaPipe not to take it for a U
    s: SPECS.fist,
    u: { t: TUCK, i: [-4, 2, 3, 2], m: [4, 2, 3, 2], r: DOWN.r, p: DOWN.p },
    v: { t: TUCK, i: [11, 2, 3, 2], m: [-9, 2, 3, 2], r: DOWN.r, p: DOWN.p },
    w: { t: [46, 30, -18, 40, 50], i: [11, 2, 3, 2], m: [1, 2, 3, 2], r: [-9, 2, 3, 2], p: DOWN.p },
    y: { t: [-12, -6, 0, -6, -8], i: DOWN.i, m: DOWN.m, r: DOWN.r, p: [-12, 2, 3, 2] },
  });

  const POSES = {};
  Object.keys(SPECS).forEach((k) => { POSES[k] = makePose(SPECS[k]); });

  // ── The hand of the person in front of the camera ──────────────────────────

  const FINGERS = [[1, 2, 3, 4], [6, 7, 8, 9], [11, 12, 13, 14], [16, 17, 18, 19], [21, 22, 23, 24]];

  /** Axes of a palm from its wrist, index, middle and little-finger knuckles. */
  function palmBasis(w, i, m, p) {
    const y = unit(sub(scale(add(add(i, m), p), 1 / 3), w));
    let x = sub(i, p);
    x = unit(sub(x, scale(y, dot(x, y))));
    return qbasis(x, y, cross(x, y));
  }

  /**
   * Copy 21 measured points (x right, y up, z towards the reader; a right hand)
   * onto the skeleton → {rot, pose}: every bone aims where the person's does.
   */
  function fromLandmarks(rig, pts) {
    const at = landmarks({ pos: rig.pos });
    const rot = qmul(palmBasis(pts[0], pts[5], pts[9], pts[17]), qinv(palmBasis(at[0], at[5], at[9], at[17])));
    const back = qinv(rot), pose = Float32Array.from(POSES.flat);
    for (let i = 0; i < JOINTS * 4; i++) pose[i] = i % 4 === 3 ? 1 : 0;
    FINGERS.forEach((chain, f) => {
      const parent = PARENT[chain[0]];
      let g = parent ? qmul(rig.local[0].q, rig.local[parent].q) : rig.local[0].q;
      for (let k = 0; k < 3; k++) {
        const j = chain[k], g0 = qmul(g, rig.local[j].q);
        const aim = qrot(back, sub(pts[f * 4 + k + 2], pts[f * 4 + k + 1]));
        g = qmul(qarc(qrot(g0, rig.local[chain[k + 1]].t), aim), g0);
        pose.set(qmul(qinv(g0), g), j * 4);
      }
    });
    return { rot: rot, pose: pose };
  }

  // ── Prints ─────────────────────────────────────────────────────────────────
  // 21 points in hand lengths, centred on the palm, y up, as the print of a
  // right hand looks on the wall (thumb to the left), and 21 half-widths.

  const RADIUS = [0.09, 0.09, 0.066, 0.058, 0.054, 0.058, 0.055, 0.051, 0.049, 0.058, 0.056, 0.053, 0.051,
    0.056, 0.053, 0.050, 0.047, 0.050, 0.046, 0.043, 0.040];
  const PALM = [-0.010, 0.012];

  function printOf(rig, pose) {
    const pts = landmarks(solve(rig, pose || POSES.flat));
    return { points: pts.map((p) => [-(p[0] - PALM[0]) / HAND, (p[1] - PALM[1]) / HAND]), radius: RADIUS.slice() };
  }

  /**
   * Print of the person's own hand from 21 measured points [x, y] (same view
   * as `printOf`): their proportions, upright, one hand length tall.
   */
  function printFrom(pts) {
    const w = pts[0], m = pts[9], dx = m[0] - w[0], dy = m[1] - w[1];
    const a = Math.atan2(dx, dy), c = Math.cos(a), s = Math.sin(a);
    const up = pts.map((p) => { const x = p[0] - w[0], y = p[1] - w[1]; return [x * c - y * s, x * s + y * c]; });
    const len = Math.max(Math.hypot(dx, dy) * 1.55, ...up.map((p) => p[1])) || 1;
    const wide = Math.hypot(up[5][0] - up[17][0], up[5][1] - up[17][1]) / len;
    const k = Math.min(1.3, Math.max(0.78, wide / 0.36));
    return { points: up.map((p) => [p[0] / len, p[1] / len - 0.44]), radius: RADIUS.map((r) => r * k) };
  }

  /** len: [thumb … little finger] length factors (0 = no finger); thick, wide: factors; open: degrees added between fingers. */
  function variant(base, v) {
    const pts = base.points.map((p) => p.slice()), rad = base.radius.map((r) => r * (v.thick || 1));
    const len = v.len || [1, 1, 1, 1, 1];
    for (let f = 0; f < 5; f++) {
      const k0 = f * 4 + (f ? 1 : 2), o = pts[k0].slice(), l = len[f];
      const a = ((f - 2) * -(v.open || 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
      for (let k = k0 + 1; k <= f * 4 + 4; k++) {
        const x = (pts[k][0] - o[0]) * l, y = (pts[k][1] - o[1]) * l;
        pts[k] = [o[0] + x * c - y * s, o[1] + x * s + y * c];
      }
    }
    return { points: pts.map((p) => [p[0] * (v.wide || 1), p[1]]), radius: rad };
  }

  // The people of the mural: grown-ups, children, and hands with fewer or shorter fingers.
  const PEOPLE = [
    { len: [1, 1, 1, 1, 1] },
    { len: [1.05, 1.08, 1.08, 1.08, 1.1], thick: 0.86, open: 2 },
    { len: [0.88, 0.84, 0.84, 0.84, 0.84], thick: 1.08, open: 3, wide: 1.02 },
    { len: [0.8, 0.72, 0.72, 0.72, 0.74], thick: 1.18, open: 5, wide: 1.04 },
    { len: [1.04, 1, 1, 1, 1], open: 6 },
    { len: [1, 0.36, 1, 1, 1], open: 2 },
    { len: [1, 1, 1.02, 0, 0], open: 2, thick: 1.04 },
    { len: [0.7, 0.34, 0.36, 0.34, 0.32], thick: 1.1 },
    { len: [1, 0.96, 0.96, 0.96, 0.96], thick: 1.14, wide: 1.06, open: 1 },
    { len: [0.96, 1, 1, 1, 1], open: -2, thick: 0.95 },
    { len: [0.12, 1, 1, 1, 1], open: 3 },
    { len: [0.92, 0.9, 0.92, 0.9, 0.86], thick: 0.98, open: 7 },
  ];

  const api = {
    JOINTS: JOINTS, HAND: HAND, PARENT: PARENT, LANDMARK: LANDMARK, BONES: BONES, SPECS: SPECS, POSES: POSES,
    FINGERS: FINGERS, RADIUS: RADIUS, PEOPLE: PEOPLE,
    createRig: createRig, solve: solve, landmarks: landmarks, mix: mix, makePose: makePose,
    fromLandmarks: fromLandmarks, printOf: printOf, printFrom: printFrom, variant: variant,
    qmul: qmul, qinv: qinv, qrot: qrot, qaxis: qaxis, qeuler: qeuler, qmix: qmix, qarc: qarc, qbasis: qbasis,
    vec: { sub: sub, add: add, scale: scale, dot: dot, cross: cross, unit: unit },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.HO = global.HO || {};
  global.HO.LandingHand = api;
})(typeof window !== 'undefined' ? window : globalThis);
