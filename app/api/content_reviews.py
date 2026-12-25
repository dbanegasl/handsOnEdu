"""
Content review of the signs (/validacion → Contenido, REQ-023).

Two kinds of access:
- the teacher (`X-Admin-Token`): makes, renews, revokes and deletes the links
  of the reviewers, and reads the report;
- a reviewer (`X-Review-Token: <id>.<secret>`, taken from the fragment of their
  link, so it never reaches the server's logs): reads the signs of their
  language, plays the videos and saves their own answers. Nothing else.

A request that carries a link is judged by the link alone: a wrong, expired or
revoked one is refused even where ADMIN_TOKEN is not set.
"""
from __future__ import annotations

import hmac
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Response, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import distinct, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import content_review as cr
from app.api.deps import hash_learner_secret, new_learner_secret, require_admin
from app.db import get_db
from app.models import ContentAnswer, ContentReviewer
from app.signs.catalog import get_catalog, sign_ids


def no_store(response: Response) -> None:
    """Names, answers and links: no copy in any cache."""
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/api", tags=["revisión de contenido"], dependencies=[Depends(no_store)])


# ── Who is asking ────────────────────────────────────────────────────────────

def review_link(x_review_token: str | None = Header(default=None), db: Session = Depends(get_db)) -> ContentReviewer | None:
    """The reviewer whose link comes with the request, or None if it brings none. A link that does not work is a 401."""
    if x_review_token is None:
        return None
    reviewer_id, _, secret = x_review_token.partition(".")
    who = db.get(ContentReviewer, reviewer_id) if reviewer_id else None
    stored = who.secret_hash if who is not None and who.secret_hash else "-" * 64
    if not hmac.compare_digest(hash_learner_secret(secret), stored):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Este enlace no es válido. Revisa que lo hayas copiado completo o pide uno nuevo")
    if who.revoked_at is not None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Este enlace está anulado. Pide uno nuevo a quien te lo envió")
    if who.expires_at is None or who.expires_at <= datetime.now(timezone.utc):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Este enlace ya venció. Pide uno nuevo a quien te lo envió")
    return who


def require_reviewer(who: ContentReviewer | None = Depends(review_link)) -> ContentReviewer:
    if who is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Para responder hace falta un enlace de revisión")
    return who


def _same_language(who: ContentReviewer, language: str) -> None:
    if who.language != language:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Este enlace es para revisar otra lengua de señas")


def can_read(language: str, who: ContentReviewer | None = Depends(review_link),
             x_admin_token: str | None = Header(default=None)) -> ContentReviewer | None:
    """A reviewer of this language, or the teacher (None)."""
    if who is None:
        require_admin(x_admin_token)
    else:
        _same_language(who, language)
    return who


def _known_language(language: str) -> str:
    try:
        get_catalog(language)
    except KeyError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Lengua de señas desconocida: {language}") from None
    return language


# ── Reviewers and their links (teacher) ──────────────────────────────────────

class LinkIn(BaseModel):
    days: int = Field(default=30, ge=1, le=365)


class ReviewerIn(LinkIn):
    name: str = Field(min_length=1, max_length=80)
    role: Literal["professional", "deaf"]


def _reviewer_out(who: ContentReviewer, answered: int = 0) -> dict:
    now = datetime.now(timezone.utc)
    link = ("none" if not who.secret_hash else "revoked" if who.revoked_at else
            "expired" if who.expires_at is None or who.expires_at <= now else "active")
    return {"id": who.id, "name": who.name, "role": who.role, "language": who.language, "link": link,
            "expires_at": who.expires_at, "created_at": who.created_at, "answered": answered}


def _answered(db: Session, who: ContentReviewer) -> int:
    return db.scalar(select(func.count(distinct(ContentAnswer.sign_id))).where(ContentAnswer.reviewer_id == who.id))


def _new_link(who: ContentReviewer, days: int) -> str:
    """The code of the link. It is only known now: the database keeps the hash of the secret."""
    secret, who.secret_hash = new_learner_secret()
    who.expires_at = datetime.now(timezone.utc) + timedelta(days=days)
    who.revoked_at = None
    return f"{who.id}.{secret}"


def _reviewer_or_404(language: str, reviewer_id: str, db: Session = Depends(get_db)) -> ContentReviewer:
    who = db.get(ContentReviewer, reviewer_id)
    if who is None or who.language != language:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Esa persona no está en la lista de revisores")
    return who


@router.get("/signs/{language}/content/reviewers", dependencies=[Depends(require_admin)],
            summary="Quién revisa el contenido y cómo está su enlace (docente)")
def list_reviewers(language: str, db: Session = Depends(get_db)):
    _known_language(language)
    rows = db.scalars(select(ContentReviewer).where(ContentReviewer.language == language).order_by(ContentReviewer.created_at))
    return [_reviewer_out(who, _answered(db, who)) for who in rows.all()]


@router.post("/signs/{language}/content/reviewers", status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_admin)],
             summary="Crear el enlace de una persona que revisa (docente); el código solo se muestra aquí")
def create_reviewer(language: str, body: ReviewerIn, db: Session = Depends(get_db)):
    _known_language(language)
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(422, "Falta el nombre")
    names = db.scalars(select(ContentReviewer.name).where(ContentReviewer.language == language))
    if any(n.casefold() == name.casefold() for n in names):
        # One person is one party, and a lost link is renewed: their answers stay together.
        raise HTTPException(status.HTTP_409_CONFLICT, f"{name} ya está en la lista. Si perdió su enlace, usa «Nuevo enlace»")
    who = ContentReviewer(language=language, name=name, role=body.role)
    db.add(who)
    db.flush()
    code = _new_link(who, body.days)
    db.commit()
    return {**_reviewer_out(who), "code": code}


@router.post("/signs/{language}/content/reviewers/{reviewer_id}/link", dependencies=[Depends(require_admin)],
             summary="Hacer otro enlace para la misma persona; el anterior deja de servir (docente)")
def renew_link(body: LinkIn, who: ContentReviewer = Depends(_reviewer_or_404), db: Session = Depends(get_db)):
    code = _new_link(who, body.days)
    db.commit()
    return {**_reviewer_out(who, _answered(db, who)), "code": code}


@router.post("/signs/{language}/content/reviewers/{reviewer_id}/revoke", dependencies=[Depends(require_admin)],
             summary="Anular un enlace; sus respuestas se conservan (docente)")
def revoke_link(who: ContentReviewer = Depends(_reviewer_or_404), db: Session = Depends(get_db)):
    who.revoked_at = who.revoked_at or datetime.now(timezone.utc)
    db.commit()
    return _reviewer_out(who, _answered(db, who))


@router.delete("/signs/{language}/content/reviewers/{reviewer_id}", status_code=status.HTTP_204_NO_CONTENT,
               dependencies=[Depends(require_admin)], summary="Borrar a una persona que revisa con todas sus respuestas (docente)")
def delete_reviewer(who: ContentReviewer = Depends(_reviewer_or_404), db: Session = Depends(get_db)):
    db.delete(who)          # the database deletes the answers (ondelete="CASCADE")
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/signs/{language}/content/report", dependencies=[Depends(require_admin)],
            summary="Estado y respuestas de cada seña (docente; también para scripts/apply-sign-reviews.py)")
def content_report(language: str, db: Session = Depends(get_db)):
    return cr.report(db, _known_language(language))


# ── What is reviewed (reviewer or teacher) ───────────────────────────────────

@router.get("/signs/{language}/content", summary="Texto, mano 3D y videos de cada seña, con su huella")
def read_content(language: str, who: ContentReviewer | None = Depends(can_read)):
    data = cr.content(_known_language(language))
    if who is not None:
        del data["problems"]
    return data


@router.get("/signs/{language}/content/media/{name}", summary="Un video o su foto, si está en el manifiesto")
def read_media(language: str, name: str, _who: ContentReviewer | None = Depends(can_read)):
    file = cr.Media(_known_language(language), sign_ids(language)).files.get(name)
    if file is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ese video no está disponible")
    path, media_type = file
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


# ── Answers (reviewer) ───────────────────────────────────────────────────────

class AnswerIn(cr.SavedAnswers):
    id: cr.Identifier                                                    # made by the browser for this save
    base: list[cr.Identifier] = Field(default_factory=list, max_length=200)   # saves this one was written on top of


def _answer_out(row: ContentAnswer) -> dict:
    return {"id": row.id, "sign_id": row.sign_id, "answers": row.answers, "seen": row.seen, "at": row.created_at}


def _latest(db: Session, who: ContentReviewer, sign_id: str | None = None) -> list[ContentAnswer]:
    stmt = select(ContentAnswer).where(ContentAnswer.reviewer_id == who.id).order_by(ContentAnswer.created_at, ContentAnswer.id)
    rows = db.scalars(stmt.where(ContentAnswer.sign_id == sign_id) if sign_id else stmt)
    return list({row.sign_id: row for row in rows}.values())


@router.get("/content-review", summary="De quién es el enlace, qué lengua revisa y lo que ya respondió")
def my_review(who: ContentReviewer = Depends(require_reviewer), db: Session = Depends(get_db)):
    return {"reviewer": {"id": who.id, "name": who.name, "role": who.role, "expires_at": who.expires_at},
            "language": who.language, "answers": [_answer_out(row) for row in _latest(db, who)]}


@router.put("/signs/{language}/content/answers/{sign_id}", summary="Guardar lo que respondió sobre una seña quien tiene el enlace")
def save_answer(language: str, sign_id: str, body: AnswerIn, who: ContentReviewer = Depends(require_reviewer),
                db: Session = Depends(get_db)):
    _same_language(who, language)
    if sign_id not in sign_ids(language):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Seña desconocida: {sign_id}")
    repeated = HTTPException(status.HTTP_409_CONFLICT, "Ese identificador ya se usó")
    same = db.get(ContentAnswer, body.id)
    if same is not None:                    # the browser did not get our reply and sent it again
        if (same.reviewer_id, same.sign_id) != (who.id, sign_id):
            raise repeated
        return _answer_out(same)
    answers, seen = body.answers.model_dump(), body.seen.model_dump()
    latest = next(iter(_latest(db, who, sign_id)), None)
    if latest is not None:
        if (latest.answers, latest.seen) == (answers, seen):
            return _answer_out(latest)
        if latest.id not in body.base:
            raise HTTPException(status.HTTP_409_CONFLICT, "Esta seña también se respondió en otro equipo o en otra pestaña")
    row = ContentAnswer(id=body.id, reviewer_id=who.id, sign_id=sign_id, answers=answers, seen=seen)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:                  # the same save arrived twice at once
        db.rollback()
        raise repeated from None
    return _answer_out(row)
