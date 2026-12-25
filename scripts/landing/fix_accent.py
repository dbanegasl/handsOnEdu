"""OpenDyslexic 0.920 (regular) draws the accent of «ó» beside the letter, not above it.

Writes a font with that single glyph corrected; landing.css uses it for U+00F3 only.
The OFL reserves the name OpenDyslexic, so this derived font carries another one.

    pip install fonttools brotli && python3 scripts/landing/fix_accent.py
"""
from pathlib import Path

from fontTools import subset
from fontTools.misc.transform import Identity
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

FONTS = Path(__file__).resolve().parents[2] / "app" / "static" / "landing" / "fonts"
SHIFT = Identity.translate(-419, 239)  # over the letter, as high as in «ú»

font = TTFont(FONTS / "opendyslexic-400.woff2")
glyphs = font.getGlyphSet()
rec = DecomposingRecordingPen(glyphs)
glyphs["oacute"].draw(rec)
top = font["CFF "].cff.topDictIndex[0]
old = top.CharStrings["oacute"]
pen = T2CharStringPen(font["hmtx"]["oacute"][0], glyphs)
moved = TransformPen(pen, SHIFT)
accent = True  # the accent is the first contour
for op, args in rec.value:
    getattr(moved if accent else pen, op)(*args)
    if op == "closePath":
        accent = False
top.CharStrings["oacute"] = pen.getCharString(old.private, old.globalSubrs)

options = subset.Options()
options.layout_features = []
options.drop_tables += ["COLR", "CPAL", "GDEF", "GPOS", "GSUB"]
sub = subset.Subsetter(options)
sub.populate(unicodes=[0xF3])
sub.subset(font)
for record in font["name"].names:
    if record.nameID in (1, 3, 4, 6, 16):
        record.string = "LecturaAcento" if record.nameID == 6 else "Lectura Acento"
cff = font["CFF "].cff
cff.fontNames = ["LecturaAcento"]
top = cff.topDictIndex[0]
for key in ("FullName", "FamilyName"):
    if key in top.rawDict:
        top.rawDict[key] = "Lectura Acento"
        setattr(top, key, "Lectura Acento")
font.flavor = "woff2"
out = FONTS / "acento-400.woff2"
font.save(out)
print(out.name, out.stat().st_size, "bytes")
