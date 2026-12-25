"""
The 3D hand in an evaluation: a sign made with it does not count towards the
score, the LMS grade, the next unit nor its mastery, unless the teacher allowed
it in the LMS activity. Leaving the evaluation does not clear the marks.
"""
from datetime import timedelta

import jwt
import pytest

from app.db import SessionLocal
from app.integrations.lti import launch as lti_launch
from app.integrations.lti.services import hand_help_allowed
from app.models import ActivitySession, LtiLaunch
from tests.test_lti import (  # noqa: F401  (platform is a fixture)
    INSTRUCTOR,
    ISS,
    _auth,
    _launch,
    _token_from,
    platform,
)

UNIT = ["a", "e", "i", "o", "u"]


@pytest.fixture
def ana(client):
    return client.post("/api/learners", json={"display_name": "Ana"}).json()["id"]


@pytest.fixture
def db_session(client):
    with SessionLocal() as db:
        yield db


def _start(client, learner_id, activity="quiz:u1", headers=None):
    r = client.post("/api/sessions", headers=headers, json={
        "learner_id": learner_id, "module": "aula_senas", "activity": activity, "language": "lsec"})
    assert r.status_code == 201, r.text
    return r.json()


def _open_hand(client, sid, sign, headers=None):
    return client.post(f"/api/sessions/{sid}/help", headers=headers, json={"sign_id": sign})


def _finish(client, sid, helped=(), wrong=(), signs=UNIT, headers=None, completed=True, **details):
    """What the Aula sends: every sign, the marks, and a score that never discounts them (the server decides)."""
    items = [{"sign_id": s, "correct": s not in wrong, **({"helped": True} if s in helped else {})} for s in signs]
    client.post(f"/api/sessions/{sid}/attempts", headers=headers, json={"attempts": items})
    r = client.post(f"/api/sessions/{sid}/finish", headers=headers, json={
        "score": sum(i["correct"] for i in items), "max_score": len(UNIT),
        "details": {"mode": "quiz", "unit": "u1", "items": items, "completed": completed, **details}})
    assert r.status_code == 200, r.text
    return r.json()


def _panel(client, learner_id):
    return client.get(f"/api/panel/learners/{learner_id}").json()


def _mastery(client, learner_id, headers=None):
    rows = client.get(f"/api/learners/{learner_id}/progress", params={"language": "lsec"}, headers=headers).json()["signs"]
    return {r["sign_id"]: r["mastery"] for r in rows}


class TestWithoutPermission:
    def test_helped_signs_do_not_count(self, client, ana):
        sess = _start(client, ana)
        assert sess["details"] is None
        out = _finish(client, sess["id"], helped=["a", "e"])
        assert (out["score"], out["max_score"]) == (3, 5)                    # 60 %: it does not pass
        assert out["details"]["helped"] == ["a", "e"] and out["details"]["hand_help"] is False
        d = _panel(client, ana)
        assert d["summary"]["units"] == {"u1": {"best": 60.0, "passed": False}}
        assert d["sessions"][0]["helped"] == ["A", "E"] and d["sessions"][0]["hand_help"] is False

    def test_the_rest_can_still_pass(self, client, ana):
        assert _finish(client, _start(client, ana)["id"], helped=["a"])["score"] == 4
        assert _panel(client, ana)["summary"]["units_passed"] == 1

    def test_mastery_neither_rises_nor_falls(self, client, ana):
        _finish(client, _start(client, ana)["id"])
        before = _mastery(client, ana)
        _finish(client, _start(client, ana)["id"], helped=["a", "e"], wrong=["e"])
        after = _mastery(client, ana)
        assert after["a"] == before["a"] and after["e"] == before["e"] and after["i"] > before["i"]

    def test_a_learner_cannot_give_the_permission(self, client, ana):
        out = _finish(client, _start(client, ana)["id"], helped=["a", "e"], hand_help=True)
        assert out["score"] == 3 and out["details"]["hand_help"] is False

    def test_other_activities_have_no_consequences(self, client, ana):
        for activity in ("lesson:u1", "review", "spell:OSO"):
            sess = _start(client, ana, activity)
            assert _open_hand(client, sess["id"], "a").status_code == 422
            assert _finish(client, sess["id"], helped=["a"])["score"] == 5
        assert _mastery(client, ana)["a"] == _mastery(client, ana)["i"]

    def test_evaluations_without_help_keep_their_details(self, client, ana):
        out = _finish(client, _start(client, ana)["id"])
        assert out["score"] == 5 and "helped" not in out["details"] and "hand_help" not in out["details"]

    def test_sessions_saved_before_the_rule_keep_their_score(self, client, db_session, ana):
        old = _start(client, ana)["id"]
        sess = db_session.get(ActivitySession, old)
        sess.ended_at, sess.score, sess.max_score = sess.started_at, 5, 5
        sess.details = {"mode": "quiz", "items": [{"sign_id": s, "correct": True, "helped": True} for s in UNIT]}
        db_session.commit()
        _finish(client, _start(client, ana)["id"], helped=UNIT)
        assert _panel(client, ana)["summary"]["units"]["u1"] == {"best": 100.0, "passed": True}


class TestLeavingAndComingBack:
    def test_the_mark_is_saved_the_moment_the_hand_opens(self, client, ana):
        sid = _start(client, ana)["id"]
        assert _open_hand(client, sid, "a").json() == {"helped": ["a"]}
        assert _open_hand(client, sid, "a").json() == {"helped": ["a"]}
        (row,) = _panel(client, ana)["sessions"]                               # the page was closed: never finished
        assert row["ended_at"] is None and row["helped"] == ["A"]

    @pytest.mark.parametrize("closed", [True, False])
    def test_coming_straight_back_goes_on_with_the_marks(self, client, ana, closed):
        first = _start(client, ana)["id"]
        _open_hand(client, first, "a")
        _open_hand(client, first, "e")
        if closed:  # «Salir»; otherwise the tab was closed
            out = _finish(client, first, helped=["a"], signs=["a"], completed=False)
            assert out["score"] == 0 and out["details"]["helped"] == ["a", "e"]
        second = _start(client, ana)
        assert second["details"] == {"helped": ["a", "e"]}
        assert _finish(client, second["id"], helped=["a", "e"])["score"] == 3
        assert _panel(client, ana)["summary"]["units_passed"] == 0
        third = _start(client, ana)                                            # finished: a new attempt starts clean
        assert third["details"] is None
        assert _finish(client, third["id"])["score"] == 5

    def test_leaving_many_times_does_not_help(self, client, ana):
        for sign in ("a", "e", "i"):
            sid = _start(client, ana)["id"]
            _open_hand(client, sid, sign)
            client.post(f"/api/sessions/{sid}/finish", json={"score": 0, "max_score": 5, "details": {"mode": "quiz", "abandoned": True}})
        assert _start(client, ana)["details"] == {"helped": ["a", "e", "i"]}

    def test_practice_or_time_clears_them(self, client, db_session, ana):
        sid = _start(client, ana)["id"]
        _open_hand(client, sid, "a")
        _start(client, ana, "lesson:u1")
        assert _start(client, ana)["details"] is None                          # there was a lesson in between
        sid = _start(client, ana)["id"]
        _open_hand(client, sid, "a")
        assert _start(client, ana, "quiz:u2")["details"] is None               # another evaluation
        sid = _start(client, ana)["id"]
        _open_hand(client, sid, "a")
        sess = db_session.get(ActivitySession, sid)
        sess.started_at -= timedelta(hours=2)
        for other in db_session.query(ActivitySession).filter(ActivitySession.id != sid):
            other.started_at -= timedelta(hours=3)
        db_session.commit()
        assert _start(client, ana)["details"] is None

    def test_a_finished_evaluation_cannot_be_marked_or_sent_again(self, client, ana):
        sid = _start(client, ana)["id"]
        _finish(client, sid, helped=["a", "e"])
        assert _open_hand(client, sid, "i").status_code == 409
        assert client.post(f"/api/sessions/{sid}/finish", json={"score": 5, "max_score": 5}).status_code == 409

    def test_another_learner_cannot_mark_it(self, client, ana):
        sid = _start(client, ana)["id"]
        assert _open_hand(client, sid, "a", {"X-Learner-Token": "otro"}).status_code == 403


class TestTeacherPermission:
    def _run(self, client, custom, **kw):
        headers = _auth(_token_from(_launch(client, custom=custom))[1])
        me = client.get("/api/lti/me", headers=headers).json()["learner"]["id"]
        sess = _start(client, me, headers=headers)
        out = _finish(client, sess["id"], headers=headers, **kw)
        grade = client.get(f"/api/lti/sessions/{sess['id']}/grade", headers=headers).json()
        return sess, out, grade, _mastery(client, me, headers)

    def test_the_lms_grade_leaves_helped_signs_out(self, client, platform):
        _, out, grade, mastery = self._run(client, {"unit": "u1"}, helped=["a", "e"])
        assert out["score"] == 3 and grade["status"] == "sent" and grade["score_given"] == 60.0
        assert "a" not in mastery and mastery["i"] > 0

    def test_allowed_in_the_activity_they_count(self, client, platform):
        sess, out, grade, mastery = self._run(client, {"unit": "u1", "hand_help": "1"}, helped=["a", "e"])
        assert sess["details"] == {"hand_help": True}
        assert out["score"] == 5 and out["details"]["hand_help"] is True and grade["score_given"] == 100.0
        assert mastery["a"] == mastery["i"]

    @pytest.mark.parametrize("value,allowed", [("1", True), ("true", True), ("Sí", True), ("0", False), ("", False), ("no", False)])
    def test_values(self, value, allowed):
        assert hand_help_allowed(LtiLaunch(custom={"hand_help": value})) is allowed
        assert hand_help_allowed(None) is False

    def test_the_teacher_chooses_it_when_adding_the_activity(self, client, platform):
        _, token = _token_from(_launch(client, roles=(INSTRUCTOR,), message=lti_launch.MSG_DEEP_LINKING, ags=False))
        for hand_help, custom in ((True, {"unit": "u1", "hand_help": "1"}), (False, {"unit": "u1"})):
            r = client.post("/api/lti/deeplink", headers=_auth(token), json={"units": ["u1"], "hand_help": hand_help})
            key = jwt.PyJWK(client.get("/lti/jwks").json()["keys"][0]).key
            claims = jwt.decode(r.json()["jwt"], key, algorithms=["RS256"], audience=ISS)
            (item,) = claims["https://purl.imsglobal.org/spec/lti-dl/claim/content_items"]
            assert item["custom"] == custom
