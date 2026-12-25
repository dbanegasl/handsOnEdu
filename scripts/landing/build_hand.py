#!/usr/bin/env python3
"""
Build app/static/landing/hand.bin, the 3D hand of the landing page (REQ-025).

    pip install numpy && python3 scripts/landing/build_hand.py

Source: hand-right.glb, the generic hand of WebXR Input Profiles (MIT, © Amazon;
app/static/landing/LICENSE-hand.md). The mesh is welded, turned to the page's
axes (fingers +Y, palm +Z, thumb +X), its wrist is lengthened, subdivided once
(Loop) and quantized. Layout (little endian), read by `parseHand` in
app/static/js/landing-scene.js:

    u32 ×4   magic "HOH1", vertices, triangles, joints
    f32 ×7   per joint: rest position xyz + rest rotation quaternion xyzw
    f32 ×6   position minimum xyz + extent xyz
    planes   zig-zag deltas of the u16 positions (x lo, x hi, y lo, …),
             joint indices (u8 ×4), weights (u8 ×4), triangle indices as distance
             to the highest index seen (u16 lo, hi)

Byte planes instead of interleaved vertices: the same data gzips ~35 % smaller.
Normals are not stored: the page computes them from the mesh, with more precision
than bytes would give (the wet paint mirrors a window; banding would show).
"""
from __future__ import annotations

import json
import struct
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "hand-right.glb"
TARGET = HERE.parents[1] / "app" / "static" / "landing" / "hand.bin"
AXES = np.array([[0, 0, -1], [0, -1, 0], [-1, 0, 0]], float)  # model → page (a rotation: det = +1)
JOINTS = 25
WRIST_CUT = -0.0655  # the model's slanted end goes; rings of a straight forearm take its place
# Height and scale of each ring: a slight swell and a bevelled edge, like a plaster cast.
FOREARM = [(-0.074, 1.0), (-0.084, 1.01), (-0.094, 1.025), (-0.1025, 1.04), (-0.1045, 1.03), (-0.1052, 0.98), (-0.1053, 0.5)]


def read_glb(path: Path):
    raw = path.read_bytes()
    size = struct.unpack("<I", raw[12:16])[0]
    doc, blob = json.loads(raw[20:20 + size]), raw[28 + size:]
    kinds = {5126: "<f4", 5121: "u1", 5123: "<u2"}
    width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}

    def accessor(i: int) -> np.ndarray:
        a = doc["accessors"][i]
        view, n, dt = doc["bufferViews"][a["bufferView"]], width[a["type"]], np.dtype(kinds[a["componentType"]])
        start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
        stride = view.get("byteStride", dt.itemsize * n)
        return np.stack([np.frombuffer(blob, dt, n, start + k * stride) for k in range(a["count"])])

    prim = doc["meshes"][0]["primitives"][0]
    return ({k: accessor(i) for k, i in prim["attributes"].items()}, accessor(prim["indices"]).reshape(-1, 3).astype(int),
            accessor(doc["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4))


def weld(attr, tris):
    pos = attr["POSITION"].astype(float)
    weights = np.zeros((len(pos), JOINTS))
    for k in range(4):
        weights[np.arange(len(pos)), attr["JOINTS_0"][:, k]] += attr["WEIGHTS_0"][:, k]
    unique, first, inverse = np.unique(np.round(pos, 6), axis=0, return_index=True, return_inverse=True)
    tris = inverse.reshape(-1)[tris]
    ok = (tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])
    return unique @ AXES.T, weights[first], tris[ok]


def replace_wrist(v, w, tris):
    """Slice the mesh at WRIST_CUT and close it again with the FOREARM rings."""
    v, w, faces, cuts = list(v), list(w), [], {}

    def cut(a, b):  # a above, b below
        key = (min(a, b), max(a, b))
        if key not in cuts:
            k = (WRIST_CUT - v[a][1]) / (v[b][1] - v[a][1])
            cuts[key] = len(v)
            v.append(v[a] + (v[b] - v[a]) * k)
            w.append(w[a] + (w[b] - w[a]) * k)
        return cuts[key]

    rim = {}
    for t in tris:
        up = [x for x in t if v[x][1] > WRIST_CUT]
        if len(up) == 3:
            faces.append(tuple(t))
        elif up:
            while not (v[t[0]][1] > WRIST_CUT and v[t[2]][1] <= WRIST_CUT):  # t[0] above, t[2] below
                t = np.roll(t, 1)
            a, b, c = t
            if len(up) == 1:
                p, q = cut(a, b), cut(a, c)
                faces.append((a, p, q))
            else:
                p, q = cut(b, c), cut(a, c)
                faces += [(a, b, p), (a, p, q)]
            rim[q] = p
    start = next(iter(rim))
    ring = [start]
    while rim[ring[-1]] != start:
        ring.append(rim[ring[-1]])
    outline = np.array([v[i] for i in ring])
    centre, n, previous = outline.mean(0), len(ring), ring
    # The outline relaxes into an ellipse: no facets on the smooth part of the arm.
    turn = np.unwrap(np.arctan2(outline[:, 2] - centre[2], outline[:, 0] - centre[0]))
    half = np.ptp(outline, axis=0) / 2
    middle = (outline.max(0) + outline.min(0)) / 2
    even = np.linspace(turn[0], turn[0] + np.sign(turn[-1] - turn[0]) * 2 * np.pi, n, endpoint=False)
    oval = np.stack([middle[0] + half[0] * np.cos(even), 0 * even, middle[2] + half[2] * np.sin(even)], 1)
    for step, (height, size) in enumerate(FOREARM):
        k = min(1.0, (step + 1) / 3)
        new = list(range(len(v), len(v) + n))
        for point in centre + (outline * (1 - k) + oval * k - centre) * size:
            v.append(np.array([point[0], height, point[2]]))
            w.append(np.eye(JOINTS)[0])
        for k in range(n):
            a, b, c, d = previous[k], previous[(k + 1) % n], new[k], new[(k + 1) % n]
            faces += [(a, b, c), (b, d, c)]
        previous = new
    hub = len(v)
    v.append(np.array([centre[0], FOREARM[-1][0], centre[2]]))
    w.append(np.eye(JOINTS)[0])
    faces += [(previous[k], previous[(k + 1) % n], hub) for k in range(n)]
    faces = np.array(faces)
    used, compact = np.unique(faces, return_inverse=True)
    return np.array(v)[used], np.array(w)[used], compact.reshape(-1, 3)


def loop_subdivide(v, w, tris):
    """One step of Loop subdivision on a closed mesh; skin weights follow the edges."""
    n = len(v)
    opposite: dict[tuple[int, int], list[int]] = {}
    around = [set() for _ in range(n)]
    for t in tris:
        for a, b, c in ((t[0], t[1], t[2]), (t[1], t[2], t[0]), (t[2], t[0], t[1])):
            opposite.setdefault((min(a, b), max(a, b)), []).append(c)
            around[a].add(b)
            around[b].add(a)
    edges = {k: n + i for i, k in enumerate(opposite)}
    mid = np.array([3 / 8 * (v[a] + v[b]) + 1 / 8 * v[o].sum(0) for (a, b), o in opposite.items()])
    mid_w = np.array([(w[a] + w[b]) / 2 for a, b in opposite])
    moved = np.empty_like(v)
    for i, ring in enumerate(around):
        m = len(ring)
        beta = (5 / 8 - (3 / 8 + np.cos(2 * np.pi / m) / 4) ** 2) / m
        moved[i] = (1 - m * beta) * v[i] + beta * v[list(ring)].sum(0)
    edge = lambda a, b: edges[(min(a, b), max(a, b))]  # noqa: E731
    out = []
    for a, b, c in tris:
        ab, bc, ca = edge(a, b), edge(b, c), edge(c, a)
        out += [(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)]
    return np.vstack([moved, mid]), np.vstack([w, mid_w]), np.array(out)


def reorder(tris):
    """Neighbouring triangles one after another, vertices numbered by first use."""
    by_vertex: dict[int, list[int]] = {}
    for i, t in enumerate(tris):
        for x in t:
            by_vertex.setdefault(int(x), []).append(i)
    done, order, recent = np.zeros(len(tris), bool), [], []
    cursor = 0
    while len(order) < len(tris):
        pick = next((i for x in reversed(recent[-12:]) for i in by_vertex[x] if not done[i]), None)
        if pick is None:
            while done[cursor]:
                cursor += 1
            pick = cursor
        done[pick] = True
        order.append(pick)
        recent += [int(x) for x in tris[pick]]
    number: dict[int, int] = {}
    out = [[number.setdefault(int(x), len(number)) for x in tris[i]] for i in order]
    return np.array(out), np.array(list(number))


def quaternion(m) -> list[float]:
    """Rotation matrix → unit quaternion xyzw (largest component first, so none is lost to rounding)."""
    d = np.array([m[0, 0], m[1, 1], m[2, 2], m[0, 0] + m[1, 1] + m[2, 2]])
    k = int(np.argmax(d))
    if k == 3:
        q = np.array([m[2, 1] - m[1, 2], m[0, 2] - m[2, 0], m[1, 0] - m[0, 1], 1 + d[3]])
    else:
        i, j, l = k, (k + 1) % 3, (k + 2) % 3
        q = np.empty(4)
        q[i] = 1 - d[3] + 2 * m[i, i]
        q[j] = m[j, i] + m[i, j]
        q[l] = m[l, i] + m[i, l]
        q[3] = m[l, j] - m[j, l]
    return list(q / np.linalg.norm(q))


def planes16(values) -> bytes:
    values = np.asarray(values).astype("<u2")
    return (values & 255).astype("u1").tobytes() + (values >> 8).astype("u1").tobytes()


def zigzag(column) -> np.ndarray:
    delta = np.diff(column.astype(int), prepend=0)
    return np.where(delta < 0, -2 * delta - 1, 2 * delta)


def main() -> None:
    attr, tris, inverse_bind = read_glb(SOURCE)
    v, w, tris = weld(attr, tris)
    v, w, tris = replace_wrist(v, w, tris)
    v, w, tris = loop_subdivide(v, w, tris)
    tris, order = reorder(tris)
    v, w = v[order], w[order]

    out = bytearray(b"HOH1" + struct.pack("<III", len(v), len(tris), JOINTS))
    for i in range(JOINTS):
        m = np.linalg.inv(inverse_bind[i].T.astype(float))
        out += struct.pack("<7f", *(AXES @ m[:3, 3]), *quaternion(AXES @ m[:3, :3]))
    low, span = v.min(0), np.ptp(v, axis=0)
    out += struct.pack("<6f", *low, *span)
    grid = np.round((v - low) / span * 16383).astype(int)
    for axis in range(3):
        out += planes16(zigzag(grid[:, axis]))
    top = np.argsort(-w, axis=1, kind="stable")[:, :4]
    share = np.take_along_axis(w, top, 1)
    share = np.round(share / share.sum(1, keepdims=True) * 255).astype(int)
    share[:, 0] += 255 - share.sum(1)
    top[share == 0] = 0
    for k in range(4):
        out += top[:, k].astype("u1").tobytes()
    for k in range(4):
        out += share[:, k].astype("u1").tobytes()
    highest, codes = 0, []
    for index in tris.reshape(-1):
        codes.append(highest - index)
        highest = max(highest, index + 1)
    out += planes16(codes)
    TARGET.write_bytes(out)
    print(f"{TARGET.name}: {len(v)} vertices, {len(tris)} triangles, {len(out)} bytes")


if __name__ == "__main__":
    main()
