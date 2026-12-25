"""The worker API client (Task 3.11). A fake HTTP session stands in for the API: no network."""

from __future__ import annotations

import hashlib
import json
import stat
import sys
import time

import pytest
import requests

from tracemate_speech.worker_api import (
    ApiError,
    Heartbeat,
    Job,
    LeaseLost,
    Unauthorized,
    WorkerApi,
    clear_scratch,
    make_scratch,
)


class Response:
    def __init__(self, status: int, body: object = None, headers: dict | None = None, content: bytes | None = None):
        self.status_code = status
        self.headers = headers or {}
        if content is not None:
            self.content = content
        else:
            self.content = b"" if body is None else json.dumps(body).encode()

    def json(self):
        if not self.content:
            raise ValueError("empty")
        return json.loads(self.content)


class FakeSession:
    """Answers scripted responses in order and records every request."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.requests: list[dict] = []

    def request(self, method, url, headers=None, json=None, timeout=None):
        self.requests.append({"method": method, "url": url, "headers": headers, "json": json})
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def api(session: FakeSession, sleeps: list | None = None) -> WorkerApi:
    return WorkerApi(
        "http://127.0.0.1:3001/",
        "t" * 40,
        "speech-test",
        session=session,
        sleep=(sleeps.append if sleeps is not None else lambda _s: None),
    )


CLAIM = {
    "jobId": "11111111-1111-4111-8111-111111111111",
    "workerId": "speech-test",
    "status": "queued",
    "completedStages": ["preparing"],
    "nextStage": "transcribing",
    "attempt": 2,
    "fencingToken": 4,
    "heartbeatSeconds": 20,
    "rerunMode": None,
}


def job(**values) -> Job:
    return Job.from_claim({**CLAIM, **values})


def test_claim_reads_the_job_and_sends_only_the_token():
    session = FakeSession(Response(200, CLAIM))
    claimed = api(session).claim()
    assert claimed == job()
    assert claimed.remaining_stages() == ["transcribing", "synchronizing", "extracting", "summarizing", "validating"]
    sent = session.requests[0]
    assert sent["url"] == "http://127.0.0.1:3001/internal/v1/processing/claims"
    assert sent["json"] == {"workerId": "speech-test"}
    assert sent["headers"] == {"authorization": "Bearer " + "t" * 40}


def test_claim_answers_none_when_nothing_waits():
    assert api(FakeSession(Response(204))).claim() is None


def test_every_job_call_proves_the_lease_and_posts_json():
    session = FakeSession(Response(200, {}), Response(200, {}))
    client = api(session)
    client.start(job(), "transcribing")
    client.complete_job(job())
    for sent in session.requests:
        assert sent["headers"]["x-worker-id"] == "speech-test"
        assert sent["headers"]["x-fencing-token"] == "4"
        assert sent["json"] == {}
    assert session.requests[0]["url"].endswith(f"/jobs/{CLAIM['jobId']}/stages/transcribing/start")


def test_a_job_with_every_stage_complete_has_nothing_to_run():
    assert job(nextStage=None).remaining_stages() == []


def test_retries_busy_and_unreachable_answers_with_retry_after_or_backoff():
    sleeps: list[float] = []
    session = FakeSession(
        Response(503, {"code": "processing_unavailable"}, {"retry-after": "2"}),
        requests.ConnectionError("down"),
        Response(429, {"code": "audio_read_busy"}, {"retry-after": "x"}),
        Response(200, {"jobId": CLAIM["jobId"], "stages": {"preparing": {"completed": True, "data": None}}}),
    )
    stages = api(session, sleeps).checkpoints(job())
    assert stages == {"preparing": {"completed": True, "data": None}}
    assert sleeps == [2.0, 2, 4.0]


def test_gives_up_after_five_tries():
    session = FakeSession(*[requests.ConnectionError("down")] * 5)
    with pytest.raises(ApiError) as raised:
        api(session).heartbeat(job())
    assert raised.value.code == "api_unreachable"


@pytest.mark.parametrize(
    ("status", "code"), [(409, "lease_lost"), (409, "job_finished"), (404, "processing_job_not_found")]
)
def test_a_lost_lease_or_a_finished_job_stops_at_once(status, code):
    session = FakeSession(Response(status, {"code": code, "message": "Stop."}))
    with pytest.raises(LeaseLost) as raised:
        api(session).progress(job(), "transcribing", 1.5)
    assert raised.value.code == code
    assert session.requests[0]["json"] == {"fraction": 1}
    assert len(session.requests) == 1


def test_a_refused_token_is_unauthorized_and_other_refusals_keep_their_code():
    with pytest.raises(Unauthorized):
        api(FakeSession(Response(401, {"code": "worker_unauthorized"}))).claim()
    with pytest.raises(ApiError) as raised:
        api(FakeSession(Response(409, {"code": "transcript_stale"}))).complete_stage(job(), "synchronizing")
    assert raised.value.code == "transcript_stale"
    assert not isinstance(raised.value, LeaseLost)


def test_publish_lines_and_complete_stage_send_their_bodies():
    session = FakeSession(Response(200, {"lineCount": 1, "withheldLineCount": 0}), Response(200, {}))
    client = api(session)
    assert client.publish_lines(job(), [{"line": 1}]) == {"lineCount": 1, "withheldLineCount": 0}
    client.complete_stage(job(), "synchronizing", {"lines": 1})
    assert session.requests[0]["method"] == "PUT"
    assert session.requests[0]["url"].endswith("/stages/synchronizing/lines")
    assert session.requests[0]["json"] == {"lines": [{"line": 1}]}
    assert session.requests[1]["json"] == {"checkpoint": {"lines": 1}}


def chunk(data: bytes, sequence: int = 0) -> dict:
    return {
        "sessionId": "22222222-2222-4222-8222-222222222222",
        "sequence": sequence,
        "byteLength": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


def test_fetch_chunk_keeps_a_verified_private_copy(tmp_path):
    audio = b"fLaC synthetic bytes"
    session = FakeSession(Response(200, content=audio))
    path = api(session).fetch_chunk(job(), chunk(audio, 3), tmp_path)
    assert path is not None and path.read_bytes() == audio
    assert path.name == "22222222-2222-4222-8222-222222222222-000003.flac"
    assert session.requests[0]["url"].endswith("/audio/22222222-2222-4222-8222-222222222222/3")
    assert session.requests[0]["json"] is None
    if sys.platform != "win32":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_fetch_chunk_reads_a_damaged_transfer_again_once(tmp_path):
    audio = b"fLaC synthetic bytes"
    session = FakeSession(Response(200, content=b"broken"), Response(200, content=audio))
    assert api(session).fetch_chunk(job(), chunk(audio), tmp_path) is not None
    session = FakeSession(Response(200, content=b"broken"), Response(200, content=b"broken"))
    with pytest.raises(ApiError) as raised:
        api(session).fetch_chunk(job(), chunk(audio), tmp_path)
    assert raised.value.code == "audio_mismatch"


def test_fetch_chunk_skips_a_withdrawn_participant(tmp_path):
    session = FakeSession(Response(409, {"code": "consent_withdrawn"}))
    assert api(session).fetch_chunk(job(), chunk(b"x"), tmp_path) is None
    assert list(tmp_path.iterdir()) == []


def test_heartbeat_marks_the_lease_lost_and_stops():
    session = FakeSession(Response(200, {}), Response(409, {"code": "lease_lost"}))
    with Heartbeat(api(session), job(heartbeatSeconds=0.01)) as beat:
        assert beat.lost.wait(2)
    assert len(session.requests) == 2


def test_heartbeat_survives_a_failed_beat():
    session = FakeSession(Response(400, {"code": "invalid_input"}), *[Response(200, {})] * 50)
    with Heartbeat(api(session), job(heartbeatSeconds=0.01)) as beat:
        time.sleep(0.1)
        assert not beat.lost.is_set()
    assert len(session.requests) >= 2


def test_scratch_is_private_empty_and_cleared(tmp_path):
    root = tmp_path / "scratch"
    root.mkdir()
    (root / "left-over.flac").write_bytes(b"old")
    scratch = make_scratch(root)
    assert list(scratch.iterdir()) == []
    assert not (root / "left-over.flac").exists()
    if sys.platform != "win32":
        assert stat.S_IMODE(root.stat().st_mode) == 0o700
        assert stat.S_IMODE(scratch.stat().st_mode) == 0o700
    (scratch / "a.flac").write_bytes(b"audio")
    clear_scratch(root)
    assert not root.exists()
