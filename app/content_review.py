"""
Content review of the signs by two parties (/validacion → Contenido, REQ-023):
a sign-language professional and a deaf person, each with their own link.

- What they look at: text of the catalog, stills of the 3D hand and reference
  videos (`data/review-media/<language>/`), each with a fingerprint.
- An answer counts while the fingerprint of what was seen is still the current one.
- A sign's content is approved when one person of each party said yes to all of
  it and nobody objects. The catalog itself only changes with
  scripts/apply-sign-reviews.py.

As a CLI, to take the answers from one database to another (e.g. from a PC to
the server). It can be repeated: what is already there is not duplicated.

  python -m app.content_review export -o answers.json [--language lsec]
  python -m app.content_review import answers.json      # «-» reads standard input
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from collections.abc import Iterable
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import config
from app.models import ContentAnswer, ContentReviewer
from app.signs.catalog import get_catalog

ROLES = ("professional", "deaf")
OBJECTIONS = ("partly", "no")
TRANSFER_FORMAT = "handsonedu.content-answers/v1"

STATIC = Path(__file__).resolve().parent / "static"
# static/hand3d has no language in its names: its postures are LSEC's.
HAND3D_LANGUAGES = {"lsec"}

# ── What is reviewed ─────────────────────────────────────────────────────────


def fingerprint(*parts: bytes) -> str:
    digest = hashlib.sha256()
    for part in parts:
        digest.update(hashlib.sha256(part).digest())
    return digest.hexdigest()[:16]


def text_fingerprint(sign: dict) -> str | None:
    """None while the catalog does not describe the sign. scripts/apply-sign-reviews.py has a copy (stdlib only)."""
    description = sign.get("description") or ""
    if not description or description.startswith("Pendiente"):
        return None
    return fingerprint(*(str(sign.get(k) or "").encode() for k in ("gloss", "description", "hint")))


@lru_cache(maxsize=4096)
def _file_fingerprint(path: Path, _mtime_ns: int, _size: int) -> str:
    return fingerprint(path.read_bytes())


def _fingerprint_of(path: Path) -> str:
    st = path.stat()
    return _file_fingerprint(path, st.st_mtime_ns, st.st_size)


def _hand3d(language: str, sign_id: str) -> dict | None:
    if language not in HAND3D_LANGUAGES:
        return None
    names = {"front": f"sign-{sign_id}.webp", "side": f"sign-{sign_id}-lado.webp"}
    files = [STATIC / "hand3d" / n for n in names.values()]
    if not all(f.is_file() for f in files):
        return None
    seen = fingerprint(*(_fingerprint_of(f).encode() for f in files))
    return {**{k: f"/static/hand3d/{n}?v={seen}" for k, n in names.items()}, "seen": seen}


# ── Videos: data/review-media/<language>/manifest.json (docs/modules/validacion.md) ──

_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}")
VIDEO_TYPES = {".mp4": "video/mp4", ".webm": "video/webm"}
PHOTO_TYPES = {".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png"}


class Media:
    """The manifest, read on every request: what is taken out of it stops being served at once."""

    def __init__(self, language: str, known_signs: Iterable[str]):
        self.folder = config.settings.review_media_dir / language
        self.videos: dict[str, list[dict]] = {}
        self.sources: dict[str, dict] = {}
        self.observed: dict[str, dict] = {}
        self.observed_by = ""
        self.files: dict[str, tuple[Path, str]] = {}   # name in the manifest → (file, media type)
        self.problems: list[str] = []                  # shown to the teacher
        path = self.folder / "manifest.json"
        if not path.is_file():
            return
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                raise ValueError("debe ser un objeto")
        except (OSError, ValueError) as exc:
            self.problems.append(f"No se pudo leer manifest.json: {exc}")
            return
        self._read_sources(data.get("sources"))
        self._read_observed(data)
        known, used = set(known_signs), set()
        videos = data.get("videos")
        for i, video in enumerate(videos if isinstance(videos, list) else []):
            try:
                self._add(video, known, used)
            except ValueError as exc:
                name = video.get("id") if isinstance(video, dict) else None
                self.problems.append(f"Video {name or i + 1}: {exc}")

    def _read_sources(self, sources) -> None:
        for key, s in (sources if isinstance(sources, dict) else {}).items():
            if not isinstance(s, dict) or not all(isinstance(s.get(k), str) and s[k].strip() for k in ("authors", "license")):
                self.problems.append(f"Origen {key}: faltan los autores o la licencia")
                continue
            source = {k: s[k] for k in ("title", "authors", "license", "license_url", "url", "changes") if isinstance(s.get(k), str)}
            for k in ("url", "license_url"):
                if not re.match(r"https?://", source.get(k, "")):
                    source.pop(k, None)
            self.sources[key] = source

    def _read_observed(self, data: dict) -> None:
        self.observed_by = data["observed_by"] if isinstance(data.get("observed_by"), str) else ""
        observed = data.get("observed")
        for sign_id, o in (observed if isinstance(observed, dict) else {}).items():
            if isinstance(o, dict):
                self.observed[sign_id] = {k: o[k] for k in ("note", "doubt") if isinstance(o.get(k), str) and o[k]}

    def _file(self, name, types: dict[str, str]) -> tuple[Path, str]:
        """A file directly inside the folder; a name with folders or a link that leaves it is refused."""
        if not isinstance(name, str) or not _NAME.fullmatch(name) or Path(name).suffix.lower() not in types:
            raise ValueError(f"nombre de archivo no válido: {name!r}")
        real = (self.folder / name).resolve()
        if real.parent != self.folder.resolve() or not real.is_file():
            raise ValueError(f"no está en la carpeta: {name}")
        return real, types[Path(name).suffix.lower()]

    def _add(self, video, known: set, used: set) -> None:
        if not isinstance(video, dict):
            raise ValueError("debe ser un objeto")
        vid = video.get("id")
        if not isinstance(vid, str) or not _NAME.fullmatch(vid) or vid in used:
            raise ValueError("falta el identificador, no es válido o está repetido")
        if video.get("sign") not in known:
            raise ValueError(f"la seña {video.get('sign')!r} no está en el catálogo")
        if video.get("source") not in self.sources:
            raise ValueError("no dice de qué origen es (autores y licencia)")
        file = self._file(video.get("file"), VIDEO_TYPES)
        photo = self._file(video["photo"], PHOTO_TYPES) if video.get("photo") else None
        item = {"id": vid, "seen": _fingerprint_of(file[0]), "file": video["file"], "photo": video["photo"] if photo else None,
                "source": video["source"], "fps": 30}
        for key, top in (("fps", 120), ("frames", 100_000), ("still", 100_000)):
            value = video.get(key)
            if type(value) in (int, float) and 0 <= value <= top and (value or key == "still"):
                item[key] = value
        used.add(vid)
        self.files[video["file"]] = file
        if photo:
            self.files[video["photo"]] = photo
        self.videos.setdefault(video["sign"], []).append(item)


def content(language: str) -> dict:
    """Everything there is to review in a language (KeyError if it does not exist)."""
    catalog = get_catalog(language)
    media = Media(language, (s["id"] for s in catalog.get("signs", [])))
    signs = []
    for s in catalog.get("signs", []):
        text = text_fingerprint(s)
        signs.append({
            "id": s["id"], "gloss": s["gloss"], "category": s["category"], "kind": s["kind"],
            "description": s.get("description", "") if text else "", "hint": s.get("hint", "") if text else "", "seen": text,
            "hand3d": _hand3d(language, s["id"]), "videos": media.videos.get(s["id"], []), "observed": media.observed.get(s["id"]),
        })
    meta = catalog["language"]
    return {
        "language": {"code": language, "name": meta.get("name", language), "short_name": meta.get("short_name") or meta.get("name", language)},
        "sources": media.sources, "observed_by": media.observed_by, "signs": signs, "problems": media.problems,
    }


# ── Answers ──────────────────────────────────────────────────────────────────

Choice = Literal["yes", "partly", "no", "unsure"]
Fingerprint = Annotated[str, Field(pattern=r"^[0-9a-f]{16}$")]
Identifier = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
VideoId = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")]


class Answers(BaseModel):
    model_config = ConfigDict(extra="forbid")

    description: Choice | None = None
    hand3d: Choice | None = None
    videos: dict[VideoId, Choice] = Field(default_factory=dict, max_length=50)
    better: str = Field(default="", max_length=2000)               # how they would describe the sign
    other_way: Literal["yes", "no", "unsure"] | None = None        # is there another way to make it?
    which: str = Field(default="", max_length=2000)
    note: str = Field(default="", max_length=2000)


class Seen(BaseModel):
    """Fingerprint of what each answer was about."""
    model_config = ConfigDict(extra="forbid")

    description: Fingerprint | None = None
    hand3d: Fingerprint | None = None
    videos: dict[VideoId, Fingerprint] = Field(default_factory=dict, max_length=50)


class SavedAnswers(BaseModel):
    answers: Answers
    seen: Seen

    @model_validator(mode="after")
    def _seen_what_was_answered(self):
        a, s = self.answers, self.seen
        if (a.description and not s.description) or (a.hand3d and not s.hand3d) or set(a.videos) - set(s.videos):
            raise ValueError("Falta la huella de lo que se vio")
        return self


def pieces(sign: dict) -> dict[str, str]:
    """What a sign has to say yes to, with its current fingerprint."""
    out = {}
    if sign["seen"]:
        out["description"] = sign["seen"]
    if sign["hand3d"]:
        out["hand3d"] = sign["hand3d"]["seen"]
    out.update({f"video:{v['id']}": v["seen"] for v in sign["videos"]})
    return out


def current_choices(row: ContentAnswer, sign: dict) -> dict[str, str]:
    """The answers of `row` about what the sign shows now."""
    given = {"description": row.answers.get("description"), "hand3d": row.answers.get("hand3d"),
             **{f"video:{k}": v for k, v in (row.answers.get("videos") or {}).items()}}
    seen = {"description": row.seen.get("description"), "hand3d": row.seen.get("hand3d"),
            **{f"video:{k}": v for k, v in (row.seen.get("videos") or {}).items()}}
    return {k: given[k] for k, now in pieces(sign).items() if given.get(k) and seen.get(k) == now}


def sign_state(sign: dict, rows: list[tuple[ContentReviewer, ContentAnswer]]) -> dict:
    """
    State of a sign's content from the latest answers of each reviewer:
    undocumented (nothing to approve yet) · disagree (one says yes and another
    objects to the same thing) · correct (someone objects) · missing (no
    complete yes from one or both parties) · approved.
    """
    wanted = pieces(sign)
    choices = [(who, row, current_choices(row, sign)) for who, row in sorted(rows, key=lambda x: (x[1].created_at, x[1].id))]
    approvals = {}
    for who, row, given in choices:
        if all(given.get(k) == "yes" for k in wanted):
            approvals.setdefault(who.role, {"reviewer_id": who.id, "name": who.name, "at": row.created_at.isoformat()})
    said = {k: {given[k] for _, _, given in choices if k in given} for k in wanted}
    objected = [k for k, v in said.items() if v & set(OBJECTIONS)]
    if not sign["seen"]:
        state = "undocumented"
    elif any("yes" in said[k] for k in objected):
        state = "disagree"
    elif objected:
        state = "correct"
    elif len(approvals) == len(ROLES):
        state = "approved"
    else:
        state = "missing"
    return {"state": state, "missing": [r for r in ROLES if r not in approvals] if sign["seen"] else [],
            "approvals": approvals if state == "approved" else {}}


def latest_answers(db: Session, language: str) -> dict[str, list[tuple[ContentReviewer, ContentAnswer]]]:
    """sign id → latest answers of each reviewer."""
    latest: dict[tuple[str, str], tuple[ContentReviewer, ContentAnswer]] = {}
    for who, row in db.execute(
            select(ContentReviewer, ContentAnswer).join(ContentAnswer.reviewer).where(ContentReviewer.language == language)
            .order_by(ContentAnswer.created_at, ContentAnswer.id)):
        latest[(who.id, row.sign_id)] = (who, row)
    out: dict[str, list] = {}
    for (_, sign_id), pair in latest.items():
        out.setdefault(sign_id, []).append(pair)
    return out


def report(db: Session, language: str) -> dict:
    """State and answers of every sign, for the teacher and for scripts/apply-sign-reviews.py."""
    data = content(language)
    answers = latest_answers(db, language)
    rows = []
    for sign in data["signs"]:
        given = answers.get(sign["id"], [])
        rows.append({
            "sign_id": sign["id"], "gloss": sign["gloss"], "seen": sign["seen"], **sign_state(sign, given),
            "answers": [{"reviewer_id": who.id, "reviewer": who.name, "role": who.role, "at": row.created_at.isoformat(),
                         **row.answers, "current": sorted(current_choices(row, sign))} for who, row in given],
        })
    return {"language": language, "exported_at": datetime.now(timezone.utc).isoformat(), "content": rows, "problems": data["problems"]}


# ── From one database to another ─────────────────────────────────────────────


class _Reviewer(BaseModel):
    id: Identifier
    language: str
    name: str = Field(min_length=1, max_length=80)
    role: Literal["professional", "deaf"]
    created_at: datetime


class _Answer(SavedAnswers):
    id: Identifier
    reviewer_id: Identifier
    sign_id: str = Field(min_length=1, max_length=40)
    created_at: datetime


class _Transfer(BaseModel):
    format: Literal["handsonedu.content-answers/v1"]
    reviewers: list[_Reviewer]
    answers: list[_Answer]


def export_answers(db: Session, language: str | None = None) -> dict:
    """Reviewers and their whole history. Links are not included, not even their hash."""
    stmt = select(ContentReviewer).order_by(ContentReviewer.created_at)
    reviewers = db.scalars(stmt.where(ContentReviewer.language == language) if language else stmt).all()
    ids = {r.id for r in reviewers}
    answers = [a for a in db.scalars(select(ContentAnswer).order_by(ContentAnswer.created_at, ContentAnswer.id)) if a.reviewer_id in ids]
    return {
        "format": TRANSFER_FORMAT,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "reviewers": [{"id": r.id, "language": r.language, "name": r.name, "role": r.role, "created_at": r.created_at.isoformat()}
                      for r in reviewers],
        "answers": [{"id": a.id, "reviewer_id": a.reviewer_id, "sign_id": a.sign_id, "answers": a.answers, "seen": a.seen,
                     "created_at": a.created_at.isoformat()} for a in answers],
    }


def import_answers(db: Session, data: dict) -> dict:
    """Add what this database does not have yet. All or nothing; ValueError if the file does not fit."""
    try:
        incoming = _Transfer.model_validate(data)
    except ValidationError as exc:
        first = exc.errors()[0]
        raise ValueError(f"El archivo no es válido: {'.'.join(map(str, first['loc']))}: {first['msg']}") from exc
    counts = {"reviewers": 0, "answers": 0, "already": 0, "namesakes": []}
    signs: dict[str, str] = {}      # reviewer → language
    for r in incoming.reviewers:
        try:
            get_catalog(r.language)
        except KeyError:
            raise ValueError(f"Esta instalación no tiene la lengua {r.language!r}") from None
        here = db.get(ContentReviewer, r.id)
        if here is None:
            if any(n.casefold() == r.name.casefold()
                   for n in db.scalars(select(ContentReviewer.name).where(ContentReviewer.language == r.language))):
                counts["namesakes"].append(r.name)
            db.add(ContentReviewer(id=r.id, language=r.language, name=r.name, role=r.role, created_at=r.created_at))
            counts["reviewers"] += 1
        elif (here.language, here.role) != (r.language, r.role):
            raise ValueError(f"{r.name} tiene aquí otra lengua u otro rol")
        signs[r.id] = r.language
    db.flush()
    known = set(db.scalars(select(ContentAnswer.id)))
    for a in incoming.answers:
        if a.reviewer_id not in signs:
            raise ValueError(f"La respuesta {a.id} no dice de quién es")
        if a.id in known:
            counts["already"] += 1
            continue
        known.add(a.id)
        db.add(ContentAnswer(id=a.id, reviewer_id=a.reviewer_id, sign_id=a.sign_id, answers=a.answers.model_dump(),
                             seen=a.seen.model_dump(), created_at=a.created_at))
        counts["answers"] += 1
    db.commit()
    return counts


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.content_review",
                                     description="Llevar las respuestas de la revisión de contenido de una base a otra")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("export", help="Guardar en un archivo quién revisó y todas sus respuestas (sin los enlaces)")
    p.add_argument("--language", help="Solo una lengua (por defecto, todas)")
    p.add_argument("-o", "--output", help="Archivo de salida (por defecto, la pantalla)")
    p = sub.add_parser("import", help="Añadir a esta base lo que le falte; se puede repetir")
    p.add_argument("file", help="Archivo de «export», o - para leerlo de la entrada estándar")
    args = parser.parse_args(argv)

    from app.db import SessionLocal
    with SessionLocal() as db:
        if args.command == "export":
            data = export_answers(db, args.language)
            text = json.dumps(data, ensure_ascii=False, indent=1) + "\n"
            if args.output:
                Path(args.output).write_text(text, encoding="utf-8")
            else:
                sys.stdout.write(text)
            print(f"{len(data['reviewers'])} revisores y {len(data['answers'])} respuestas.", file=sys.stderr)
            return 0
        try:
            raw = sys.stdin.read() if args.file == "-" else Path(args.file).read_text(encoding="utf-8")
            counts = import_answers(db, json.loads(raw))
        except (OSError, ValueError) as exc:
            print(f"✗ Nada guardado. {exc}", file=sys.stderr)
            return 1
    print(f"Añadidos: {counts['reviewers']} revisores y {counts['answers']} respuestas. Ya estaban: {counts['already']} respuestas.")
    for name in counts["namesakes"]:
        print(f"⚠ Ya había otra persona llamada {name} en esta base: ahora son dos.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
