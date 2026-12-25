"""Content review by two parties (/validacion → Contenido, REQ-023): links, answers, approval, videos, transfer."""
import dataclasses
import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from alembic import command
from sqlalchemy import text

from app import config
from app import content_review as cr
from app import migrate as m
from app.db import Base, SessionLocal, make_engine
from app.models import ContentAnswer, ContentReviewer
from app.signs import catalog as catalog_module
from app.signs.catalog import get_catalog

BASE = "/api/signs/lsec/content"
ADMIN = {"X-Admin-Token": "s3cret"}


@pytest.fixture(params=["open", "with ADMIN_TOKEN"])
def teacher(request, client, monkeypatch, tmp_path):
    """The teacher's client, with and without ADMIN_TOKEN, and an empty folder of videos."""
    token = "" if request.param == "open" else "s3cret"
    monkeypatch.setattr(config, "settings", dataclasses.replace(config.settings, admin_token=token, review_media_dir=tmp_path / "media"))
    client.headers.update(ADMIN if token else {})
    return client


@pytest.fixture
def anyone(teacher, stranger):
    """A browser without the teacher's token."""
    return stranger


def _reviewer(teacher, name="Ana Ejemplo", role="professional", days=30, language="lsec"):
    r = teacher.post(f"/api/signs/{language}/content/reviewers", json={"name": name, "role": role, "days": days})
    assert r.status_code == 201, r.text
    return r.json()


def _link(reviewer):
    return {"X-Review-Token": reviewer["code"]}


def _sign(teacher, sign_id="a"):
    return next(s for s in teacher.get(BASE).json()["signs"] if s["id"] == sign_id)


def _body(sign, base=(), better="", **choices):
    """Answers to everything the sign shows (yes unless said otherwise), with the fingerprints a browser would send."""
    videos = {v["id"]: v["seen"] for v in sign["videos"]}
    answers = {"description": "yes" if sign["seen"] else None, "hand3d": "yes" if sign["hand3d"] else None,
               "videos": {k: "yes" for k in videos}, "other_way": "no", "better": better, **choices}
    return {"id": uuid.uuid4().hex, "base": list(base), "answers": answers,
            "seen": {"description": sign["seen"], "hand3d": sign["hand3d"] and sign["hand3d"]["seen"], "videos": videos}}


def _save(http, reviewer, sign, **kw):
    return http.put(f"{BASE}/answers/{sign['id']}", json=_body(sign, **kw), headers=_link(reviewer))


def _state(teacher, sign_id="a"):
    return next(r for r in teacher.get(f"{BASE}/report").json()["content"] if r["sign_id"] == sign_id)


def _edit_catalog(monkeypatch, sign_id, **changes):
    data = json.loads(json.dumps(get_catalog("lsec")))
    next(s for s in data["signs"] if s["id"] == sign_id).update(changes)
    monkeypatch.setattr(cr, "get_catalog", lambda code: data)


@pytest.fixture
def videos(teacher):
    """Two made-up videos of the sign «a»."""
    folder = config.settings.review_media_dir / "lsec"
    folder.mkdir(parents=True)
    for name in ("uno.mp4", "dos.mp4", "uno.webp"):
        (folder / name).write_bytes(name.encode() * 50)
    manifest = {
        "sources": {"ejemplo": {"title": "Corpus de ejemplo", "authors": "Autora Inventada", "license": "CC BY 4.0",
                                "license_url": "https://example.org/licencia", "url": "javascript:alert(1)"}},
        "observed": {"a": {"note": "El pulgar sale hacia un lado."}},
        "videos": [{"id": "uno", "sign": "a", "file": "uno.mp4", "photo": "uno.webp", "source": "ejemplo", "fps": 25, "frames": 40, "still": 0},
                   {"id": "dos", "sign": "a", "file": "dos.mp4", "source": "ejemplo"}],
    }

    def write(change=None):
        if change:
            change(manifest)
        (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    write()
    return folder, write


class TestLinks:
    def test_the_code_is_shown_once_and_only_its_hash_is_stored(self, teacher):
        who = _reviewer(teacher, name="  Ana   Ejemplo ")
        assert who["name"] == "Ana Ejemplo" and who["link"] == "active"
        secret = who["code"].partition(".")[2]
        assert len(secret) >= 43
        listed = teacher.get(f"{BASE}/reviewers").json()
        assert [r["id"] for r in listed] == [who["id"]] and "code" not in listed[0]
        with SessionLocal() as db:
            row = db.get(ContentReviewer, who["id"])
            assert len(row.secret_hash) == 64 and secret not in str(vars(row))

    @pytest.mark.parametrize("bad", [{"name": "  "}, {"role": "otro"}, {"days": 0}, {"days": 366}, {"name": "x" * 81}])
    def test_invalid(self, teacher, bad):
        assert teacher.post(f"{BASE}/reviewers", json={"name": "Ana", "role": "deaf", "days": 5, **bad}).status_code == 422

    def test_one_person_is_one_party(self, teacher):
        _reviewer(teacher)
        r = teacher.post(f"{BASE}/reviewers", json={"name": "ana ejemplo", "role": "deaf"})
        assert r.status_code == 409 and "Nuevo enlace" in r.json()["detail"]

    def test_who_the_link_belongs_to(self, teacher, anyone):
        who = _reviewer(teacher)
        me = anyone.get("/api/content-review", headers=_link(who))
        assert me.status_code == 200 and me.headers["cache-control"] == "no-store"
        assert me.json()["reviewer"]["name"] == "Ana Ejemplo" and me.json()["language"] == "lsec" and me.json()["answers"] == []

    def test_wrong_links(self, teacher, anyone):
        who, other = _reviewer(teacher), _reviewer(teacher, "Luis Muestra", "deaf")
        mixed = who["id"] + "." + other["code"].partition(".")[2]
        for code in ("", ".", "x", who["id"], who["id"] + ".", who["code"][:-1], who["code"] + "x", mixed, "0" * 32 + ".x", "ñ.ñ".encode("latin-1")):
            for path in ("/api/content-review", BASE, f"{BASE}/media/uno.mp4"):
                assert anyone.get(path, headers={"X-Review-Token": code}).status_code == 401, code

    def test_a_link_that_does_not_work_is_refused_even_without_admin_token(self, teacher, anyone):
        """Without ADMIN_TOKEN everybody is a teacher, but a request with a link is judged by the link."""
        who = _reviewer(teacher)
        sign = _sign(teacher)
        with SessionLocal() as db:
            db.get(ContentReviewer, who["id"]).expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
            db.commit()
        for r in (anyone.get(BASE, headers=_link(who)), anyone.get("/api/content-review", headers=_link(who)), _save(anyone, who, sign)):
            assert r.status_code == 401 and "venció" in r.json()["detail"]
        assert teacher.get(f"{BASE}/reviewers").json()[0]["link"] == "expired"

    def test_revoke_and_renew_keep_the_answers(self, teacher, anyone):
        who, sign = _reviewer(teacher), _sign(teacher)
        assert _save(anyone, who, sign).status_code == 200
        assert teacher.post(f"{BASE}/reviewers/{who['id']}/revoke").json()["link"] == "revoked"
        for r in (anyone.get(BASE, headers=_link(who)), _save(anyone, who, sign)):
            assert r.status_code == 401 and "anulado" in r.json()["detail"]
        assert _state(teacher)["answers"][0]["reviewer"] == "Ana Ejemplo"
        new = teacher.post(f"{BASE}/reviewers/{who['id']}/link", json={"days": 7}).json()
        assert new["link"] == "active" and new["code"] != who["code"] and new["answered"] == 1
        assert anyone.get("/api/content-review", headers=_link(who)).status_code == 401
        assert len(anyone.get("/api/content-review", headers=_link(new)).json()["answers"]) == 1

    def test_delete_takes_the_answers_with_it(self, teacher, anyone):
        who, other, sign = _reviewer(teacher), _reviewer(teacher, "Luis Muestra", "deaf"), _sign(teacher)
        _save(anyone, who, sign)
        _save(anyone, other, sign)
        assert teacher.delete(f"{BASE}/reviewers/{who['id']}").status_code == 204
        assert teacher.delete(f"{BASE}/reviewers/{who['id']}").status_code == 404
        assert anyone.get("/api/content-review", headers=_link(who)).status_code == 401
        with SessionLocal() as db:
            assert [a.reviewer_id for a in db.query(ContentAnswer)] == [other["id"]]


class TestPermissions:
    def test_without_a_link(self, teacher, anyone):
        """Only with ADMIN_TOKEN is there somebody who is not the teacher."""
        who, sign = _reviewer(teacher), _sign(teacher)
        closed = bool(config.settings.admin_token)
        for path in (BASE, f"{BASE}/reviewers", f"{BASE}/report"):
            assert anyone.get(path).status_code == (401 if closed else 200)
        assert anyone.get(f"{BASE}/media/uno.mp4").status_code == (401 if closed else 404)
        assert anyone.get("/api/content-review").status_code == 401
        # An answer always belongs to somebody: not even the teacher saves one.
        assert teacher.put(f"{BASE}/answers/a", json=_body(sign)).status_code == 401
        if closed:
            assert anyone.post(f"{BASE}/reviewers", json={"name": "X", "role": "deaf"}).status_code == 401
            assert anyone.delete(f"{BASE}/reviewers/{who['id']}").status_code == 401

    def test_a_link_opens_nothing_else(self, teacher, anyone, monkeypatch):
        who = _reviewer(teacher)
        monkeypatch.setattr(config, "settings", dataclasses.replace(config.settings, admin_token="s3cret"))
        me = f"{BASE}/reviewers/{who['id']}"
        as_admin = {"X-Admin-Token": who["code"]}
        for headers in (_link(who), as_admin):
            for r in (
                anyone.get(f"{BASE}/reviewers", headers=headers), anyone.get(f"{BASE}/report", headers=headers),
                anyone.post(f"{BASE}/reviewers", json={"name": "X", "role": "deaf"}, headers=headers),
                anyone.post(f"{me}/link", json={}, headers=headers), anyone.post(f"{me}/revoke", headers=headers), anyone.delete(me, headers=headers),
                anyone.get("/api/signs/lsec/reviews", headers=headers), anyone.get("/api/panel/overview", headers=headers),
                anyone.post("/api/signs/lsec/templates/import", json={"templates": []}, headers=headers),
            ):
                assert r.status_code == 401, r.request.url
        assert anyone.get(BASE, headers=_link(who)).status_code == 200

    def test_each_one_sees_and_changes_only_their_own(self, teacher, anyone):
        ana, luis, sign = _reviewer(teacher), _reviewer(teacher, "Luis Muestra", "deaf"), _sign(teacher)
        saved = _save(anyone, ana, sign, note="solo mía").json()
        assert "solo mía" not in anyone.get("/api/content-review", headers=_link(luis)).text
        assert "solo mía" not in anyone.get(BASE, headers=_link(luis)).text
        # Neither with her identifier: it is refused and hers stays.
        body = {**_body(sign, note="de Luis"), "id": saved["id"]}
        assert anyone.put(f"{BASE}/answers/a", json=body, headers=_link(luis)).status_code == 409
        assert [a["note"] for a in _state(teacher)["answers"]] == ["solo mía"]
        assert anyone.put(f"{BASE}/answers/a", json={**_body(sign), "reviewer_id": ana["id"]}, headers=_link(luis)).status_code == 200
        assert {a["reviewer"]: a["note"] for a in _state(teacher)["answers"]} == {"Ana Ejemplo": "solo mía", "Luis Muestra": ""}

    def test_a_link_for_another_language(self, teacher, anyone, monkeypatch, tmp_path):
        content = tmp_path / "content"
        for code in ("lsec", "xx"):
            (content / code).mkdir(parents=True)
            data = {**get_catalog("lsec"), "language": {**get_catalog("lsec")["language"], "code": code}}
            (content / code / "catalog.json").write_text(json.dumps(data), encoding="utf-8")
        monkeypatch.setattr(catalog_module, "settings", dataclasses.replace(config.settings, content_dir=content))
        who, sign = _reviewer(teacher, language="xx"), _sign(teacher)
        assert anyone.get("/api/signs/xx/content", headers=_link(who)).status_code == 200
        # The pictures of the 3D hand are LSEC's: another language does not show them.
        assert not any(s["hand3d"] for s in anyone.get("/api/signs/xx/content", headers=_link(who)).json()["signs"])
        for r in (anyone.get(BASE, headers=_link(who)), anyone.get(f"{BASE}/media/uno.mp4", headers=_link(who)), _save(anyone, who, sign)):
            assert r.status_code == 403
        assert teacher.delete(f"{BASE}/reviewers/{who['id']}").status_code == 404

    def test_unknown_language_or_sign(self, teacher, anyone):
        who, sign = _reviewer(teacher), _sign(teacher)
        for path in ("content", "content/report", "content/reviewers", "content/media/x.mp4"):
            assert teacher.get(f"/api/signs/klingon/{path}").status_code == 404
        assert anyone.put(f"{BASE}/answers/zzz", json=_body(sign), headers=_link(who)).status_code == 404


class TestAnswers:
    def test_saved_and_back_on_another_computer(self, teacher, anyone):
        who, sign = _reviewer(teacher), _sign(teacher)
        saved = _save(anyone, who, sign, description="partly", better="El pulgar va separado", other_way="yes", which="En la Costa")
        assert saved.status_code == 200
        mine = anyone.get("/api/content-review", headers=_link(who)).json()["answers"]
        assert mine == [saved.json()] and mine[0]["answers"]["better"] == "El pulgar va separado"

    def test_history_stays_and_a_repeated_save_counts_once(self, teacher, anyone):
        who, sign = _reviewer(teacher), _sign(teacher)
        first = _body(sign, description="no")
        put = lambda body: anyone.put(f"{BASE}/answers/a", json=body, headers=_link(who))  # noqa: E731
        assert put(first).json()["id"] == put(first).json()["id"] == first["id"]
        second = _body(sign, base=[first["id"]])
        assert put(second).status_code == 200
        assert put(_body(sign, base=[second["id"]])).json()["id"] == second["id"]      # nothing changed: no new row
        with SessionLocal() as db:
            assert [a.answers["description"] for a in db.query(ContentAnswer).order_by(ContentAnswer.created_at)] == ["no", "yes"]

    def test_does_not_step_on_what_was_answered_elsewhere(self, teacher, anyone):
        who, sign = _reviewer(teacher), _sign(teacher)
        here = _save(anyone, who, sign, note="equipo 1").json()
        assert _save(anyone, who, sign, note="equipo 2", base=[here["id"]]).status_code == 200
        late = _save(anyone, who, sign, note="equipo 1, sin conexión", base=[here["id"]])
        assert late.status_code == 409 and "otro equipo" in late.json()["detail"]
        assert _state(teacher)["answers"][0]["note"] == "equipo 2"

    @pytest.mark.parametrize("change", [
        {"answers": {"description": "tal vez"}}, {"answers": {"otra": "yes"}}, {"answers": {"note": "x" * 2001}},
        {"answers": {"videos": {"../x": "yes"}}}, {"answers": {"description": "yes"}, "seen": {}},     # without the fingerprint of what was seen
        {"answers": {"videos": {"uno": "yes"}}, "seen": {"videos": {}}}, {"seen": {"description": "no es una huella"}}, {"id": "corto"},
    ])
    def test_invalid(self, teacher, anyone, change):
        who = _reviewer(teacher)
        body = {"id": uuid.uuid4().hex, "answers": {}, "seen": {}, **change}
        assert anyone.put(f"{BASE}/answers/a", json=body, headers=_link(who)).status_code == 422


class TestApproval:
    @pytest.fixture
    def two(self, teacher):
        return _reviewer(teacher), _reviewer(teacher, "Luis Muestra", "deaf")

    def test_needs_both_parties(self, teacher, anyone, two):
        ana, luis = two
        sign = _sign(teacher)
        assert (_state(teacher)["state"], _state(teacher)["missing"]) == ("missing", ["professional", "deaf"])
        _save(anyone, ana, sign)
        assert (_state(teacher)["state"], _state(teacher)["missing"], _state(teacher)["approvals"]) == ("missing", ["deaf"], {})
        _save(anyone, luis, sign)
        s = _state(teacher)
        assert (s["state"], s["missing"]) == ("approved", [])
        assert {k: v["name"] for k, v in s["approvals"].items()} == {"professional": "Ana Ejemplo", "deaf": "Luis Muestra"}

    def test_two_people_of_the_same_party_are_not_enough(self, teacher, anyone, two):
        sign = _sign(teacher)
        for who in (two[0], _reviewer(teacher, "Eva Muestra", "professional")):
            _save(anyone, who, sign)
        assert (_state(teacher)["state"], _state(teacher)["missing"]) == ("missing", ["deaf"])

    @pytest.mark.parametrize("ana,luis,state", [
        ({}, {"description": "no"}, "disagree"), ({"hand3d": "partly"}, {}, "disagree"),
        ({"description": "no"}, {"description": "partly"}, "correct"), ({}, {"hand3d": "unsure"}, "missing"), ({}, {"hand3d": None}, "missing"),
    ])
    def test_when_they_do_not_agree(self, teacher, anyone, two, ana, luis, state):
        sign = _sign(teacher)
        _save(anyone, two[0], sign, **ana)
        _save(anyone, two[1], sign, **luis)
        assert _state(teacher)["state"] == state and _state(teacher)["approvals"] == {}

    def test_one_objection_alone(self, teacher, anyone, two):
        _save(anyone, two[0], _sign(teacher), description="no")
        assert (_state(teacher)["state"], _state(teacher)["missing"]) == ("correct", ["professional", "deaf"])

    def test_a_change_of_mind_counts(self, teacher, anyone, two):
        sign = _sign(teacher)
        _save(anyone, two[0], sign)
        first = _save(anyone, two[1], sign, description="no").json()
        assert _state(teacher)["state"] == "disagree"
        _save(anyone, two[1], sign, base=[first["id"]])
        assert _state(teacher)["state"] == "approved"

    def test_a_sign_without_description_cannot_be_approved(self, teacher, anyone, two):
        sign = _sign(teacher, "hola")
        assert sign["seen"] is None and sign["description"] == "" and sign["hand3d"] is None
        for who in two:
            assert _save(anyone, who, sign, better="Mano abierta que sale de la frente").status_code == 200
        s = _state(teacher, "hola")
        assert s["state"] == "undocumented" and len(s["answers"]) == 2

    def test_a_new_text_asks_again_and_keeps_the_history(self, teacher, anyone, two, monkeypatch):
        sign = _sign(teacher)
        for who in two:
            _save(anyone, who, sign)
        _edit_catalog(monkeypatch, "a", hint="Otra pista.")
        s = _state(teacher)
        assert (s["state"], s["missing"]) == ("missing", ["professional", "deaf"])
        assert [a["current"] for a in s["answers"]] == [["hand3d"], ["hand3d"]] and s["answers"][0]["description"] == "yes"
        assert _state(teacher, "b")["state"] == "missing"
        # Saying yes to the new text is enough: the 3D hand is still the one they saw.
        new, mine = _sign(teacher), anyone.get("/api/content-review", headers=_link(two[0])).json()["answers"][0]
        assert new["seen"] != sign["seen"]
        _save(anyone, two[0], new, base=[mine["id"]])
        assert _state(teacher)["missing"] == ["deaf"]

    def test_an_answer_about_the_old_text_does_not_approve_the_new_one(self, teacher, anyone, two, monkeypatch):
        """The page was open while the catalog changed: what counts is what they had in front."""
        sign = _sign(teacher)
        _edit_catalog(monkeypatch, "a", description="Otra descripción.")
        for who in two:
            assert _save(anyone, who, sign).status_code == 200
        assert _state(teacher)["state"] == "missing"

    def test_a_new_posture_asks_again(self, teacher, anyone, two, monkeypatch, tmp_path):
        folder = tmp_path / "static" / "hand3d"
        folder.mkdir(parents=True)
        for name in ("sign-a.webp", "sign-a-lado.webp"):
            (folder / name).write_bytes((cr.STATIC / "hand3d" / name).read_bytes())
        monkeypatch.setattr(cr, "STATIC", tmp_path / "static")
        sign = _sign(teacher)
        for who in two:
            _save(anyone, who, sign)
        assert _state(teacher)["state"] == "approved"
        (folder / "sign-a-lado.webp").write_bytes(b"otra postura")
        assert [a["current"] for a in _state(teacher)["answers"]] == [["description"], ["description"]]


class TestVideos:
    def test_without_the_folder_everything_else_works(self, teacher):
        data = teacher.get(BASE).json()
        assert data["sources"] == {} and data["problems"] == [] and not any(s["videos"] for s in data["signs"])

    def test_shown_with_their_credit(self, teacher, anyone, videos):
        who = _reviewer(teacher)
        data = anyone.get(BASE, headers=_link(who)).json()
        sign = next(s for s in data["signs"] if s["id"] == "a")
        assert [v["id"] for v in sign["videos"]] == ["uno", "dos"] and sign["observed"]["note"]
        assert (sign["videos"][0]["fps"], sign["videos"][0]["frames"], sign["videos"][0]["still"]) == (25, 40, 0)
        source = data["sources"][sign["videos"][0]["source"]]
        assert source["authors"] == "Autora Inventada" and source["license_url"].startswith("https://") and "url" not in source
        assert "problems" not in data

    def test_only_with_a_link_or_the_teacher_and_never_in_a_shared_cache(self, teacher, anyone, videos):
        who = _reviewer(teacher)
        url = f"{BASE}/media/uno.mp4"
        r = anyone.get(url, headers=_link(who))
        assert r.status_code == 200 and r.content == b"uno.mp4" * 50 and r.headers["content-type"] == "video/mp4"
        assert r.headers["cache-control"] == "private, no-store"
        assert anyone.get(f"{BASE}/media/uno.webp", headers=_link(who)).headers["content-type"] == "image/webp"
        assert teacher.get(url).status_code == 200
        if config.settings.admin_token:
            assert anyone.get(url).status_code == 401
        teacher.post(f"{BASE}/reviewers/{who['id']}/revoke")
        assert anyone.get(url, headers=_link(who)).status_code == 401

    @pytest.mark.parametrize("name", ["manifest.json", "suelto.mp4", "..%2Ffuera.mp4", "%2e%2e%2ffuera.mp4", "..%5Cfuera.mp4", "%2Fetc%2Fpasswd",
                                      "enlace.mp4", "uno.mp4%00", "sub%2Funo.mp4"])
    def test_nothing_outside_the_manifest(self, teacher, videos, name):
        folder, write = videos
        (folder / "suelto.mp4").write_bytes(b"no esta en el manifiesto")
        (folder.parent / "fuera.mp4").write_bytes(b"fuera")
        (folder / "enlace.mp4").symlink_to(folder.parent / "fuera.mp4")
        assert teacher.get(f"{BASE}/media/{name}").status_code == 404

    @pytest.mark.parametrize("bad,why", [
        ({"file": "../fuera.mp4"}, "nombre"), ({"file": "/etc/passwd"}, "nombre"), ({"file": "enlace.mp4"}, "carpeta"), ({"file": "falta.mp4"}, "carpeta"),
        ({"file": "manifest.json"}, "nombre"), ({"photo": "uno.mp4"}, "nombre"), ({"sign": "zzz"}, "catálogo"), ({"source": "nadie"}, "origen"),
        ({"id": "uno"}, "repetido"), ({"id": None}, "identificador"),
    ])
    def test_a_bad_entry_is_left_out_and_the_teacher_is_told(self, teacher, videos, bad, why):
        folder, write = videos
        (folder.parent / "fuera.mp4").write_bytes(b"fuera")
        (folder / "enlace.mp4").symlink_to(folder.parent / "fuera.mp4")
        write(lambda man: man["videos"].append({"id": "tres", "sign": "a", "file": "dos.mp4", "source": "ejemplo", **bad}))
        data = teacher.get(BASE).json()
        assert [v["id"] for s in data["signs"] for v in s["videos"]] == ["uno", "dos"]
        assert len(data["problems"]) == 1 and why in data["problems"][0]

    @pytest.mark.parametrize("content", ["{", "[]", '"x"'])
    def test_a_broken_manifest_does_not_break_the_page(self, teacher, videos, content):
        (videos[0] / "manifest.json").write_text(content, encoding="utf-8")
        data = teacher.get(BASE).json()
        assert len(data["signs"]) == 50 and "manifest.json" in data["problems"][0]

    def test_no_credit_no_video(self, teacher, videos):
        videos[1](lambda man: man["sources"]["ejemplo"].pop("license"))
        assert not any(s["videos"] for s in teacher.get(BASE).json()["signs"])

    def test_each_video_is_answered_and_taking_one_out_retires_it(self, teacher, anyone, videos):
        folder, write = videos
        ana, luis = _reviewer(teacher), _reviewer(teacher, "Luis Muestra", "deaf")
        sign = _sign(teacher)
        for who in (ana, luis):
            _save(anyone, who, sign, videos={"uno": "yes", "dos": "no"})
        assert _state(teacher)["state"] == "correct"
        write(lambda man: man["videos"].pop())
        assert _state(teacher)["state"] == "approved"            # what is left, both said yes to it
        assert teacher.get(f"{BASE}/media/dos.mp4").status_code == 404
        # Another file under the same name is another video.
        (folder / "uno.mp4").write_bytes(b"otro video")
        assert (_state(teacher)["state"], _state(teacher)["missing"]) == ("missing", ["professional", "deaf"])


class TestTransfer:
    """From the PC's database to the server's."""

    @pytest.fixture
    def file(self, teacher, anyone):
        ana, luis, sign = _reviewer(teacher), _reviewer(teacher, "Luis Muestra", "deaf"), _sign(teacher)
        first = _save(anyone, ana, sign, description="no").json()
        _save(anyone, ana, sign, base=[first["id"]])
        _save(anyone, luis, sign)
        self.codes = [ana["code"], luis["code"]]
        with SessionLocal() as db:
            return json.loads(json.dumps(cr.export_answers(db, "lsec")))

    def _empty(self):
        with SessionLocal() as db:
            for who in db.query(ContentReviewer):
                db.delete(who)
            db.commit()

    def test_can_be_repeated(self, teacher, file):
        before = _state(teacher)
        self._empty()
        assert _state(teacher)["answers"] == []
        with SessionLocal() as db:
            assert cr.import_answers(db, file) == {"reviewers": 2, "answers": 3, "already": 0, "namesakes": []}
            assert cr.import_answers(db, file) == {"reviewers": 0, "answers": 0, "already": 3, "namesakes": []}
            assert db.query(ContentAnswer).count() == 3 and db.query(ContentReviewer).count() == 2
        assert _state(teacher) == before and before["state"] == "approved"

    def test_the_links_do_not_travel(self, teacher, anyone, file):
        assert not any(k in json.dumps(file) for k in ("secret", "hash", *(c.partition(".")[2] for c in self.codes)))
        self._empty()
        with SessionLocal() as db:
            cr.import_answers(db, file)
        assert [r["link"] for r in teacher.get(f"{BASE}/reviewers").json()] == ["none", "none"]
        for code in (*self.codes, file["reviewers"][0]["id"] + ".", file["reviewers"][0]["id"] + "." + "-" * 64):
            assert anyone.get("/api/content-review", headers={"X-Review-Token": code}).status_code == 401
        # A new link there continues with the same answers.
        new = teacher.post(f"{BASE}/reviewers/{file['reviewers'][0]['id']}/link", json={}).json()
        assert len(anyone.get("/api/content-review", headers=_link(new)).json()["answers"]) == 1

    def test_does_not_touch_the_link_or_the_later_answers_of_the_destination(self, teacher, anyone, file):
        code = {"X-Review-Token": self.codes[0]}
        mine = anyone.get("/api/content-review", headers=code).json()["answers"][0]
        later = anyone.put(f"{BASE}/answers/a", json=_body(_sign(teacher), base=[mine["id"]], note="después"), headers=code)
        assert later.status_code == 200
        with SessionLocal() as db:
            assert cr.import_answers(db, file)["already"] == 3
        assert anyone.get("/api/content-review", headers=code).json()["answers"][0]["answers"]["note"] == "después"

    @pytest.mark.parametrize("break_it", [
        lambda f: f.update(format="otro"), lambda f: f["answers"][0].update(id="x"), lambda f: f["answers"][2]["answers"].update(description="quizá"),
        lambda f: f["answers"][2].update(reviewer_id="0" * 32), lambda f: f["reviewers"][1].update(language="klingon"),
    ])
    def test_a_file_that_does_not_fit_changes_nothing(self, teacher, file, break_it):
        self._empty()
        break_it(file)
        with SessionLocal() as db, pytest.raises(ValueError):
            cr.import_answers(db, file)
        with SessionLocal() as db:
            assert db.query(ContentReviewer).count() == 0 and db.query(ContentAnswer).count() == 0

    def test_command(self, teacher, file, tmp_path, capsys, monkeypatch):
        out = tmp_path / "respuestas.json"
        assert cr.main(["export", "--language", "lsec", "-o", str(out)]) == 0
        self._empty()
        assert cr.main(["import", str(out)]) == 0 and "2 revisores y 3 respuestas" in capsys.readouterr().out
        monkeypatch.setattr("sys.stdin", out.open(encoding="utf-8"))
        assert cr.main(["import", "-"]) == 0 and "Ya estaban: 3" in capsys.readouterr().out
        out.write_text("{", encoding="utf-8")
        assert cr.main(["import", str(out)]) == 1 and "Nada guardado" in capsys.readouterr().err


def test_migration_on_a_database_with_reviews_and_back(tmp_path):
    """A 0.24.1 install (revision 0004) with recognition reviews: they stay on the way up and on the way back."""
    eng = make_engine(f"sqlite:///{tmp_path / 'handsonedu.db'}")
    with eng.begin() as conn:
        command.upgrade(m.alembic_config(conn), "0004")
        conn.execute(text(
            "INSERT INTO sign_reviews (language, sign_id, reviewer, content_ok, recognizable, good_ok, good_trials, bad_ok, bad_trials, decision, engine, created_at)"
            " VALUES ('lsec', 'a', 'Ana Ejemplo', 1, 1, 3, 3, 0, 3, 'ok', '{}', '2026-12-24 10:00:00')"))
    review = "SELECT sign_id, reviewer, good_ok, decision, created_at FROM sign_reviews"
    with eng.connect() as conn:
        before = conn.execute(text(review)).all()
    assert m.migrate(eng) == ("0004", m.head_revision())
    assert m.check(eng) == []
    with eng.begin() as conn:
        assert conn.execute(text(review)).all() == before
        conn.execute(text("INSERT INTO content_reviewers (id, language, name, role, created_at) VALUES ('r', 'lsec', 'Ana', 'deaf', '2026-12-25')"))
        command.downgrade(m.alembic_config(conn), "0004")
        assert conn.execute(text(review)).all() == before
        assert not {t for t in Base.metadata.tables if t.startswith("content_")} & {r[0] for r in conn.execute(text("SELECT name FROM sqlite_master"))}
    assert m.migrate(eng) == ("0004", m.head_revision())
