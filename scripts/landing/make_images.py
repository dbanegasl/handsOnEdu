"""
Still images of the landing page (REQ-025), drawn by its own 3D scene.

    python3 scripts/landing/make_images.py [http://localhost:9876]

They are what visitors see without WebGL, without a GPU, with reduced motion or
data saver, and what everybody sees before the scene is ready. Run it again
after changing the look of the scene, the poses or the stations (`SPOTS`).

Needs a running copy of the app, Playwright with Chromium, and Pillow. With a
GPU it takes ~20 s; on WSL the environment below picks the real one.

Transparency comes from two renders, over a white and over a black wall: what
changes between them is the wall, so alpha = 1 − (white − black).
"""
import base64
import io
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "app" / "static" / "landing" / "img"
BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:9876").rstrip("/")

HARNESS = """
<style>@font-face{font-family:Archivo;src:url(/static/landing/fonts/archivo.woff2);font-weight:500 900;font-stretch:62% 125%}
body{margin:0;font-family:Archivo}canvas{display:block}</style><canvas id=c></canvas><div id=over></div>"""

SCRIPT = """
window.make = async () => {
  const H = HO.LandingHand, L = HO.LandingScene, S = HO.LandingStory, c = document.getElementById('c');
  const gl = c.getContext('webgl2', {alpha: false, antialias: true}), hand = L.parseHand(await (await fetch('/static/landing/hand.bin')).arrayBuffer());
  const scene = await new L.Scene(c, gl, hand, {}).ready(), base = H.printOf(scene.rig);
  H.PEOPLE.forEach((p, i) => { const v = H.variant(base, p); scene.bakeTile(i, v.points, v.radius, i + 1); });
  const LOOK = Object.assign({}, S.LOOKS.claro, {soft: [0.52, 1]}), SUN = {sun: [-0.62, 0.55, 0.56], sunTint: [1, 0.99, 0.97]};
  let version = 1;
  const draw = (view, prints, hand, wall, relief) => {
    scene.resize(view.w, view.h, view.scale || 1);
    scene.setLook(Object.assign({}, LOOK, wall ? {wall, relief} : {}));
    const v = Object.assign({lamp: {x: 0, y: 0, z: 200, power: 0}, band: 1e6}, SUN, view);
    scene.render(v, prints.map((p) => Object.assign({alpha: 1, wet: 0, rot: 0, tile: p.person || 0}, p, {rgb: L.hex(S.INK[p.ink] || p.ink)})), [], version++, hand);
    return c.toDataURL('image/png').split(',')[1];
  };
  const matte = (view, prints, hand) => [draw(view, prints, hand, '#FFFFFF', 0), draw(view, prints, hand, '#000000', 0), draw(view, [], null, '#FFFFFF', 0)];
  const place = (h, u, ink) => ({x: h.x * u, y: h.y * u, z: h.z * u, size: h.size * u, rot: H.qeuler(...h.rot), pose: H.POSES[h.pose], arm: h.arm || 0.03, mirror: false,
    inkA: L.hex(S.INK[ink]), inkB: L.hex(S.INK[ink]), flow: 1, wet: 1, points: h.points || 0});
  window.still = (name, px, wide, change) => {
    const u = px / 2, s = S.SPOTS[name], h = Object.assign({}, s.hand, wide ? s.wide.hand : {}, change || {});
    const p = s.print && Object.assign({}, s.print, wide ? s.wide.print : {});
    const view = {x: -px / 2, y: -px / 2, w: px, h: px, eye: 0};
    return matte(view, p ? [{x: p.x * u, y: p.y * u, size: p.size * u, rot: p.rot, ink: p.ink, person: p.person, wet: 0.9}] : (s.prints || []).map((q) => Object.assign({}, q, {x: q.x * u, y: q.y * u, size: q.size * u})), place(h, u, s.ink));
  };
  window.wallOnly = (n) => draw({x: 0, y: 0, w: n, h: n}, [], null);
  window.printOnly = (n) => matte({x: -n / 2, y: -n / 2, w: n, h: n}, [{x: 0, y: 0, size: n / L.TILE_SPAN, ink: '#000000'}], null);
  window.muralOnly = (w, h, unit, holes) => matte({x: 0, y: 0, w, h}, S.mural({x: 0, y: 0, w, h}, holes, unit), null);
  window.rowOnly = (w, h, n) => matte({x: 0, y: 0, w, h}, S.row({x: 0, y: 0, w, h}, n), null);
  window.card = (w, h) => {
    const r = {x: 925, y: 322, u: 505}, s = S.SPOTS.hero, p = s.print, hand = place(Object.assign({}, s.hand, {x: 0.26, y: 0.12, z: 0.26}), r.u, 'achiote');
    hand.x += r.x; hand.y += r.y;
    const at = (q, ink, person) => ({x: r.x + q.x * r.u, y: r.y + q.y * r.u, size: q.size * r.u, rot: q.rot, ink, person, wet: 0.9});
    draw({x: 0, y: 0, w, h}, [at(p, 'achiote', 0), at({x: -0.05, y: 0.4, size: 0.36, rot: -0.3}, 'retama', 2)], hand, '#F6F5F2', 1);
  };
};
"""


FREE = """() => {
  const m = document.getElementById('lp-mural-art').getBoundingClientRect(), at = (e, k) => { const r = e.getBoundingClientRect(); return {x: r.x - m.x - k, y: r.y - m.y - k, w: r.width + 2 * k, h: r.height + 2 * k}; };
  const g = at(document.getElementById('lp-gap'), 0), u = Math.min(g.w, g.h);
  return [Math.round(m.width), Math.round(m.height), [at(document.querySelector('.lp-mural-copy'), 10), {x: g.x + g.w / 2 - u * 0.42, y: g.y + g.h / 2 - u * 0.46, w: u * 0.84, h: u * 0.92}]];
}"""


def array(b64):
    return np.asarray(Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB"), dtype=np.float32) / 255


def cut_out(images, feather=0):
    white, black, empty = (array(i) for i in images)
    alpha = np.clip(1 - ((white - black) / np.maximum(empty, 0.2)).mean(2), 0, 1)
    if feather:  # the shadow may reach the edge of the picture: let it fade there
        ramp = lambda n: np.clip(np.minimum(np.arange(n), np.arange(n)[::-1]) / (n * feather), 0, 1)
        k = np.minimum.outer(ramp(alpha.shape[0]), ramp(alpha.shape[1]))
        alpha = alpha * k * k * (3 - 2 * k)
    alpha = np.where(alpha < 0.02, 0, alpha)
    rgb = np.where(alpha[..., None] > 0, black / np.maximum(alpha[..., None], 1e-3), 0)
    return Image.fromarray((np.dstack([np.clip(rgb, 0, 1), alpha]) * 255 + 0.5).astype(np.uint8), "RGBA")


def save(image, name, quality=70, size=None):
    if size:
        image = image.resize(size, Image.LANCZOS)
    image.save(OUT / name, quality=quality, alpha_quality=80, method=6)
    print(f"{name:26} {image.width}x{image.height}  {(OUT / name).stat().st_size / 1024:6.1f} KB")


def seamless(img, n, blend=120):
    """Square of n + blend px → a tile of n px whose edges meet."""
    a = np.asarray(img, dtype=np.float32)
    k = np.linspace(0, 1, blend)[None, :, None]
    a = np.concatenate([a[:, :blend] * k + a[:, n:n + blend] * (1 - k), a[:, blend:n]], 1)
    k = k.transpose(1, 0, 2)
    return np.concatenate([a[:blend] * k + a[n:n + blend] * (1 - k), a[blend:n]], 0)


def icons(page, mark):
    body = f'<g color="#FFFFFF" transform="translate(7.5 6.5) scale(.77)">{mark}</g>'
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="{{rx}}" fill="#1F3FBF"/>{body}</svg>'
    (OUT / "favicon.svg").write_text(svg.format(rx=13), encoding="utf-8")
    for name, size, rx in (("favicon-96.png", 96, 13), ("apple-touch-icon.png", 180, 0), ("icon-512.png", 512, 0)):
        page.set_viewport_size({"width": size, "height": size})
        page.set_content(f"<style>body{{margin:0;background:transparent}}svg{{display:block;width:{size}px}}</style>" + svg.format(rx=rx))
        page.screenshot(path=OUT / name, omit_background=True)


def main():
    env = dict(os.environ, GALLIUM_DRIVER="d3d12", MESA_D3D12_DEFAULT_ADAPTER_NAME="NVIDIA", LD_LIBRARY_PATH="/usr/lib/wsl/lib")
    OUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(env=env, args=["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-gpu"])
        page = browser.new_page(viewport={"width": 1200, "height": 630})
        page.on("pageerror", lambda e: print("ERROR", e))
        page.goto(BASE + "/?escena=fija")
        signs = page.evaluate("[...document.querySelectorAll('input[name=sign]')].map((i) => i.value)")
        mark = page.evaluate("document.getElementById('lp-hand-5').innerHTML")
        murals = {}  # the free places of the mural, as the page lays them out
        for name, size, unit in (("mural.webp", (1440, 900), 200), ("mural-medio.webp", (820, 1100), 140), ("mural-alto.webp", (390, 844), 96)):
            page.set_viewport_size({"width": size[0], "height": size[1]})
            page.wait_for_timeout(400)
            w, h, holes = page.evaluate(FREE)
            k = 1 if size[0] > 700 else 2
            murals[name] = (w * k, h * k, unit * k, [{a: v * k for a, v in hole.items()} for hole in holes])
        page.goto(BASE + "/health")
        page.evaluate("(h) => { document.body.innerHTML = h; }", HARNESS)
        for name in ("landing-hand", "landing-scene", "landing-story"):
            page.add_script_tag(url=f"{BASE}/static/js/{name}.js")
        page.add_script_tag(content=SCRIPT)
        page.evaluate("make()")

        for name, spot, wide in (("hero", "hero", False), ("hero-ancha", "hero", True), ("ve", "ve", False), ("juega", "play", False),
                                 ("juega-ancha", "play", True), ("avisa", "avisa", False), ("protege", "care", False), ("cuida", "ways", False)):
            save(cut_out(page.evaluate("([s, w]) => still(s, 1100, w)", [spot, wide]), 0.13), f"{name}.webp", 68, (720, 720) if wide else (960, 960))
        for sign in signs:
            for suffix, yaw in (("", 0), ("-lado", 75), ("-detras", 180)):
                shot = page.evaluate("([s, y]) => still('sign', 1000, false, {pose: s, rot: [-4, y, 0]})", [sign, yaw])
                save(cut_out(shot, 0.13), f"sign-{sign}{suffix}.webp", 62, (760, 760))
        save(cut_out(page.evaluate("printOnly(512)")), "print.webp", 60)
        save(cut_out(page.evaluate("rowOnly(1600, 220, 13)")), "clase.webp", 46)
        for name, (w, h, unit, holes) in murals.items():
            save(cut_out(page.evaluate("(a) => muralOnly(...a)", [w, h, unit, holes])), name, 42, (round(w * 0.86), round(h * 0.86)) if w > 900 else None)

        n = 860
        tile = seamless(Image.open(io.BytesIO(base64.b64decode(page.evaluate(f"wallOnly({n + 120})")))).convert("RGB"), n)
        tile = np.clip(tile / np.percentile(tile, 55, axis=(0, 1)) * 252, 0, 255).astype(np.uint8)
        save(Image.fromarray(tile), "wall.webp", 34)

        page.set_viewport_size({"width": 1200, "height": 630})
        page.evaluate("""async () => { card(1200, 630); await document.fonts.load('900 100px Archivo');
          document.getElementById('over').innerHTML = `<div style="position:absolute;left:56px;top:62px;width:600px;color:#16182B;font-weight:900;letter-spacing:-.02em;white-space:nowrap;line-height:.86">
            <div style="font-size:109px;font-stretch:112%">Todas las</div><div style="font-size:140px;font-stretch:125%">manos</div><div style="font-size:122px;font-stretch:106%;margin-top:6px">cuentan.</div>
            <div style="font-size:35px;font-weight:700;font-stretch:88%;letter-spacing:-.01em;line-height:1.2;margin-top:44px;white-space:normal">Aprende lengua de señas y participa en clase con tus manos. Gratis y de código abierto.</div></div>`; }""")
        page.wait_for_timeout(150)
        page.evaluate("card(1200, 630)")
        shot = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
        shot.save(OUT / "og.jpg", quality=84, optimize=True, progressive=True)
        print("og.jpg", (OUT / "og.jpg").stat().st_size // 1024, "KB")
        icons(browser.new_page(), mark)
        browser.close()


if __name__ == "__main__":
    main()
