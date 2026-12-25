"""
Pictures of the 3D hand (ho-hand3d.js): icons instead of hand emojis, and the
stills of every sign it demonstrates, for whoever does not get the 3D scene.

    python3 scripts/hand3d/make_images.py [http://localhost:9876]

Run it again after changing a posture. Needs a running copy of the app,
Playwright with Chromium, and Pillow. With a GPU it takes a few seconds.
"""
import base64
import io
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

OUT = Path(__file__).resolve().parents[2] / "app" / "static" / "hand3d"
BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:9876").rstrip("/")

# name: (posture, paint, turn in degrees). They count fingers or show a gesture; none of them claims to be a sign.
FRONT = [-4, 0, 0]
ICONS = {
    "fist": ("fist", "#5B7BEA", FRONT), "one": ("one", "#D93A1E", FRONT), "two": ("two", "#EE7622", FRONT), "three": ("three", "#F6B60D", FRONT),
    "four": ("four", "#2FA876", FRONT), "five": ("five", "#E4577F", FRONT), "thumbs-up": ("thumbs_up", "#2FA876", [0, 10, 70]),
    "ok": ("f", "#5B7BEA", [-4, -30, 0]), "call": ("y", "#EE7622", FRONT), "ily": ("ily", "#5B7BEA", FRONT),
}

SCRIPT = """
async () => {
  document.body.innerHTML = '<div id="box" style="width:480px;height:480px"></div>';
  const M = HO.Hand3D, box = window.box = M.create(document.getElementById('box'), {quiet: true, scale: 1, force: true, lang: 'fotos'});
  M.DEMOS.fotos = {};
  await box.ready;
  const draw = () => { box.now.pose = null; box._sleep(); box.last = 0; box._tick(1000); box._sleep(); box._draw(); return box.canvas.toDataURL('image/png').split(',')[1]; };
  const look = box.look;
  window.sign = (id, yaw) => { M.DEMOS.fotos[id] = M.DEMOS.lsec[id]; box.show({sign: id, yaw, side: 'left'}); return draw(); };
  window.icon = (pose, ink, rot) => {
    M.DEMOS.fotos[pose] = {rot};
    box.rooms = {[pose]: {up: 0.78, side: 0.72}}; // room for any turn: it is cropped later
    box.want.sign = null; box.show({sign: pose, yaw: 0, side: 'left'});
    const shot = (l, c) => { box.look = l; box.scene.setLook(l); box.ink = box.markInk = HO.LandingScene.hex(c); return draw(); };
    const out = [shot(Object.assign({}, look, {wall: '#000000', band: '#000000', relief: 0}), ink),
      shot({wall: '#000000', band: '#000000', shade: [1, 1, 1], relief: 0, flat: true, outline: '#FFFFFF'}, '#FFFFFF')];
    return out;
  };
  return Object.keys(M.DEMOS.lsec);
}
"""


def picture(b64):
    return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")


def save(image, name, quality):
    image.save(OUT / name, quality=quality, alpha_quality=80, method=6)
    return (OUT / name).stat().st_size


def main():
    env = dict(os.environ, GALLIUM_DRIVER="d3d12", MESA_D3D12_DEFAULT_ADAPTER_NAME="NVIDIA", LD_LIBRARY_PATH="/usr/lib/wsl/lib")
    OUT.mkdir(parents=True, exist_ok=True)
    total = 0
    with sync_playwright() as p:
        browser = p.chromium.launch(env=env, args=["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-gpu"])
        page = browser.new_page(viewport={"width": 600, "height": 600})
        page.on("pageerror", lambda e: print("ERROR", e))
        page.goto(BASE + "/health")
        page.add_script_tag(url=f"{BASE}/static/js/ho-hand3d.js")
        signs = page.evaluate(SCRIPT)
        for sign in signs:
            for suffix, yaw in (("", 0), ("-lado", 75), ("-detras", 180), ("-otro-lado", -75)):
                total += save(picture(page.evaluate("([s, y]) => sign(s, y)", [sign, yaw])), f"sign-{sign}{suffix}.webp", 72)
        icons = {}
        for name, args in ICONS.items():
            colour, mask = (np.asarray(picture(i), dtype=np.float32) / 255 for i in page.evaluate("(a) => icon(...a)", list(args)))
            alpha = mask.max(2)
            rgb = np.clip(colour / np.maximum(alpha, 0.05)[..., None], 0, 1)
            cut = Image.fromarray((np.dstack([rgb, alpha]) * 255 + 0.5).astype(np.uint8), "RGBA")
            cut = cut.crop((0, 0, 352 if name == "thumbs-up" else 480, 404))  # just below the paint: the forearm is not needed
            cut = cut.crop(cut.getchannel("A").point(lambda v: 255 * (v > 8)).getbbox())
            side = int(max(cut.size) * 1.04)
            icons[name] = Image.new("RGBA", (side, side))
            icons[name].paste(cut, ((side - cut.width) // 2, (side - cut.height) // 2))
        # Two hands side by side: the second one is the first in a mirror.
        five = icons["five"].crop(icons["five"].getbbox())
        two = Image.new("RGBA", (five.width * 2, five.width * 2))
        two.paste(five.transpose(Image.FLIP_LEFT_RIGHT), (0, five.width - five.height // 2))
        two.paste(five, (five.width, five.width - five.height // 2))
        icons["hands"] = two
        for name, icon in icons.items():
            size = save(icon.resize((224, 224), Image.LANCZOS), f"icon-{name}.webp", 78)
            total += size
            print(f"icon-{name}.webp  {size / 1024:.1f} KB")
        browser.close()
    print(f"{len(signs)} signs × 4 + {len(icons)} icons: {total / 1024:.0f} KB")


if __name__ == "__main__":
    main()
