#!/usr/bin/env python3
"""
Apply the reviews of /validacion to a sign catalog (REQ-023). Stdlib only.

It takes the JSON of either part, or both files at once:
- Contenido («Descargar JSON»): `validated: true`, `validated_by` and
  `validated_at` need the approval of both parties, a sign-language
  professional and a deaf person, of the text the catalog has now. A sign with
  answers and without both approvals → `validated: false` (by/at removed).
- Reconocimiento («Para el catálogo (JSON)»), latest review of each sign:
  decision `retirar`, or accepted done wrong without the interpreter overriding
  to `ok` → `assess: false` (out of unit evaluations, still in lessons);
  otherwise `assess` is removed (default: assessed). It never validates by
  itself; content wrong there → `validated: false`, unless both parties
  approved it later.

`validated_by` keeps being one text, now with the two names («Ana y Luis»):
everything that reads it works as before. Who is who is not written: the
catalog is public, and being deaf is personal data.

Without --write it only prints what would change. Afterwards regenerate the
video prompt document (`python3 scripts/gen_video_prompts.py`) and open a PR.

    python3 scripts/apply-sign-reviews.py contenido-senas-lsec-2026-12-25.json
    python3 scripts/apply-sign-reviews.py contenido.json revision.json --write
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def latest_reviews(reviews: list[dict]) -> dict[str, dict]:
    """Latest review per sign (by created_at, then id)."""
    out: dict[str, dict] = {}
    for r in sorted(reviews, key=lambda r: (str(r.get("created_at") or ""), r.get("id") or 0)):
        out[r["sign_id"]] = r
    return out


def text_fingerprint(sign: dict) -> str | None:
    """Copy of app/content_review.py text_fingerprint() (a test compares them)."""
    description = sign.get("description") or ""
    if not description or description.startswith("Pendiente"):
        return None
    digest = hashlib.sha256()
    for key in ("gloss", "description", "hint"):
        digest.update(hashlib.sha256(str(sign.get(key) or "").encode()).digest())
    return digest.hexdigest()[:16]


def _when(value) -> datetime:
    try:
        when = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)
    return when if when.tzinfo else when.replace(tzinfo=timezone.utc)


def approval(row: dict | None, sign: dict) -> dict | None:
    """Who approved the content and when: one person of each party, about the text the catalog has now."""
    if not row or row.get("state") != "approved" or row.get("seen") != text_fingerprint(sign):
        return None
    both = [(row.get("approvals") or {}).get(party) or {} for party in ("professional", "deaf")]
    names = [str(p.get("name") or "").strip() for p in both]
    if not all(names) or names[0].casefold() == names[1].casefold():
        return None
    last = max((str(p.get("at") or "") for p in both), key=_when)
    return {"by": " y ".join(names), "at": last}


def target_flags(sign: dict, review: dict | None = None, content: dict | None = None) -> dict:
    """What the catalog entry should say. A key that is missing stays as it is."""
    flags: dict = {}
    approved = approval(content, sign)
    if approved:
        flags = {"validated": True, "validated_by": approved["by"], "validated_at": approved["at"][:10]}
    elif content and (content.get("answers") or content.get("state") == "approved"):
        flags = {"validated": False}
    if review:
        wrong_accepted = (review.get("bad_ok") or 0) > 0 and review.get("decision") != "ok"
        flags["assess"] = not (review.get("decision") == "retirar" or wrong_accepted)
        wrong = review.get("content_ok") is False or review.get("decision") == "corregir"
        if wrong and not (approved and _when(approved["at"]) > _when(review.get("created_at"))):
            flags = {"validated": False, "assess": flags["assess"]}
    return flags


def apply(catalog: dict, reviews: list[dict], content: list[dict] | None = None) -> list[str]:
    """Update `catalog` in place; return one human line per change."""
    by_id = {s["id"]: s for s in catalog.get("signs", [])}
    latest, contents = latest_reviews(reviews), {c["sign_id"]: c for c in content or []}
    changes: list[str] = []
    for sign_id in dict.fromkeys([*latest, *contents]):
        sign = by_id.get(sign_id)
        if sign is None:
            changes.append(f"⚠ {sign_id}: no está en el catálogo (se ignora)")
            continue
        flags = target_flags(sign, latest.get(sign_id), contents.get(sign_id))
        before = {k: sign.get(k) for k in ("validated", "validated_by", "validated_at", "assess")}
        if "validated" in flags:
            sign["validated"] = flags["validated"]
            for key in ("validated_by", "validated_at"):
                if flags["validated"]:
                    sign[key] = flags[key]
                else:
                    sign.pop(key, None)
        if flags.get("assess") is True:
            sign.pop("assess", None)
        elif "assess" in flags:
            sign["assess"] = False
        after = {k: sign.get(k) for k in before}
        if after != before:
            parts = []
            if before["validated"] != after["validated"] or before["validated_by"] != after["validated_by"]:
                parts.append("validada por " + after["validated_by"] if after["validated"] else "NO validada")
            if (before["assess"] is False) != (after["assess"] is False):
                parts.append("fuera de la evaluación" if after["assess"] is False else "vuelve a la evaluación")
            changes.append(f"{sign_id} ({sign.get('gloss', sign_id)}): " + (", ".join(parts) or "fecha actualizada"))
    return changes


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("files", type=Path, nargs="+", metavar="archivo", help="JSON de Contenido, de Reconocimiento o los dos")
    p.add_argument("--catalog", type=Path, help="catálogo (por defecto app/content/<lengua>/catalog.json)")
    p.add_argument("--write", action="store_true", help="guardar los cambios en el catálogo")
    args = p.parse_args(argv)

    reviews, content, languages = [], [], set()
    for file in args.files:
        data = json.loads(file.read_text(encoding="utf-8"))
        data = data if isinstance(data, dict) else {"reviews": data}
        if "reviews" not in data and "content" not in data:
            print(f"✗ {file} no es un informe de /validacion", file=sys.stderr)
            return 2
        reviews += data.get("reviews") or []
        content += data.get("content") or []
        languages.add(data.get("language", "lsec"))
    if len(languages) > 1:
        print("✗ Los archivos son de lenguas distintas", file=sys.stderr)
        return 2
    language = languages.pop()
    path = args.catalog or ROOT / "app" / "content" / language / "catalog.json"
    catalog = json.loads(path.read_text(encoding="utf-8"))
    if catalog.get("language", {}).get("code") != language:
        print(f"✗ El catálogo {path} no es de la lengua {language!r}", file=sys.stderr)
        return 2

    changes = apply(catalog, reviews, content)
    for line in changes:
        print("  " + line)
    if reviews and not content:
        print("Solo Reconocimiento: no valida ninguna seña. Para eso hace falta el JSON de Contenido, con las dos aprobaciones.")
    validated = sum(1 for s in catalog.get("signs", []) if s.get("validated"))
    print(f"{len(changes)} cambio(s). Señas validadas en el catálogo: {validated} de {len(catalog.get('signs', []))}.")
    if not changes:
        return 0
    if not args.write:
        print("Nada guardado: repite con --write para aplicarlo.")
        return 0
    path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"✔ Guardado en {path}. Ahora: python3 scripts/gen_video_prompts.py y revisa el diff antes del PR.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
