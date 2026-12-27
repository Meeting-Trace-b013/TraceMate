"""The extracting stage against a fake worker API (ADR 035, E1 and E8). No network, key or model."""

from __future__ import annotations

import json
from datetime import date

import pytest
import requests

from tracemate_extraction import cli
from tracemate_extraction.extract import Extractor
from tracemate_extraction.llm import ModelChain, ModelUnavailable, ScriptedChat
from tracemate_extraction.pipeline import ApiError, LeaseLost, WorkerApi, run_extracting_stage, run_summarizing_stage
from tracemate_extraction.prompt import system_prompt

JOB = "11111111-1111-4111-8111-111111111111"
TOKEN = "t" * 40
TRANSCRIPT = {
    "jobId": JOB,
    "lines": [
        {"line": 1, "speaker": "Sara", "text": "Sara will send the synthetic report by Friday."},
        {"line": 3, "speaker": "Omar", "text": "We agreed to use the synthetic plan."},
    ],
    "withheldLineCount": 1,
}
MANIFEST = {"sessions": [{"startedAt": "2026-12-14T09:00:00.000Z"}, {"startedAt": "2026-12-14T08:59:00.000Z"}]}
REPLY = {
    "items": [
        {
            "type": "task",
            "title": "Send the synthetic report",
            "owner": "Sara",
            "deadline_text": "Friday",
            "evidence": [1],
        },
        {"type": "agreement", "title": "Use the synthetic plan", "owner": None, "evidence": [3]},
    ]
}


class Response:
    def __init__(self, status: int, body: object | None = None, headers: dict | None = None) -> None:
        self.status_code = status
        self._body = body
        self.headers = headers or {}
        self.content = b"" if body is None else json.dumps(body).encode()

    def json(self):
        if self._body is None:
            raise ValueError("no body")
        return self._body


class FakeApi:
    """Answers worker API routes. ``script`` maps "METHOD /path-suffix" to a list of responses."""

    def __init__(self, script: dict[str, list] | None = None, checkpoint: dict | None = None) -> None:
        self.calls: list[tuple[str, str, object, dict]] = []
        self.script = script or {}
        self.stage = checkpoint

    def request(self, method, url, headers=None, json=None, timeout=None):
        path = url.split(f"/jobs/{JOB}/", 1)[1]
        key = f"{method} {path}"
        self.calls.append((method, path, json, headers))
        if self.script.get(key):
            answer = self.script[key].pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer
        if key == "GET checkpoints":
            return Response(200, {"jobId": JOB, "stages": {"extracting": self.stage} if self.stage else {}})
        if key == "GET transcript":
            return Response(200, TRANSCRIPT)
        if key == "GET manifest":
            return Response(200, MANIFEST)
        if key == "PUT stages/extracting/checkpoint":
            self.stage = {"completed": False, "data": json["data"]}
            return Response(200, {"status": "extracting"})
        if key == "PUT stages/summarizing/summary":
            return Response(200, {"jobId": JOB, "withheld": False, "topics": len(json["topics"])})
        if key == "PUT stages/extracting/items":
            return Response(200, {"jobId": JOB, "itemCount": len(json["items"]), "linkedDuplicates": 0})
        return Response(200, {"status": "extracting"})

    def keys(self) -> list[str]:
        return [f"{m} {p}" for m, p, _, _ in self.calls]


def api(fake: FakeApi, sleeps: list[float] | None = None) -> WorkerApi:
    waits = sleeps if sleeps is not None else []
    return WorkerApi("http://127.0.0.1:3001/", TOKEN, "worker-1", 7, session=fake, sleep=waits.append)


def extractor(*replies) -> tuple[Extractor, ScriptedChat]:
    model = ScriptedChat(list(replies), "scripted:model")
    return Extractor(ModelChain([model])), model


def test_runs_the_stage_and_publishes_checked_items():
    fake = FakeApi()
    ex, model = extractor(REPLY)
    outcome = run_extracting_stage(api(fake), JOB, ex)
    assert outcome.status == "published"
    assert outcome.item_count == 2
    assert fake.keys() == [
        "GET checkpoints",
        "POST stages/extracting/start",
        "GET transcript",
        "GET manifest",
        "PUT stages/extracting/checkpoint",
        "PUT stages/extracting/items",
        "POST stages/extracting/complete",
    ]
    published = next(body for m, p, body, _ in fake.calls if p == "stages/extracting/items")["items"]
    assert [(i["type"], i["owner"], i["evidenceLines"]) for i in published] == [
        ("task", "Sara", [1]),
        ("agreement", None, [3]),
    ]
    # The deadline resolves from the first session's date; the raw model answer is never sent.
    assert published[0]["deadline"] == "2026-12-18"
    assert all("aiOriginal" not in i for i in published)
    headers = fake.calls[0][3]
    assert headers["authorization"] == f"Bearer {TOKEN}"
    assert headers["x-worker-id"] == "worker-1" and headers["x-fencing-token"] == "7"
    # The members are the speakers, so an owner can only be a participant.
    assert "Sara" in model.calls[0][1] and "Omar" in model.calls[0][1]


def test_a_retry_publishes_the_saved_result_without_calling_a_model():
    saved = {"completed": False, "data": {"items": [{"type": "task", "title": "Saved", "evidenceLines": [1]}]}}
    fake = FakeApi(checkpoint=saved)
    ex, model = extractor()  # no reply left: a model call would fail
    outcome = run_extracting_stage(api(fake), JOB, ex, meeting_date=date(2026, 12, 14))
    assert outcome.status == "published" and outcome.reused_checkpoint
    assert model.calls == []
    assert "GET transcript" not in fake.keys()


def test_an_already_complete_stage_does_nothing():
    fake = FakeApi(checkpoint={"completed": True, "data": None})
    outcome = run_extracting_stage(api(fake), JOB, extractor()[0])
    assert outcome.status == "already_complete"
    assert fake.keys() == ["GET checkpoints"]


def test_waits_on_429_and_503_and_connection_errors_then_succeeds():
    fake = FakeApi(
        {
            "PUT stages/extracting/items": [
                Response(429, {"code": "busy"}, {"retry-after": "3"}),
                Response(503, {"code": "processing_unavailable"}),
                requests.ConnectionError("reset"),
            ]
        }
    )
    sleeps: list[float] = []
    outcome = run_extracting_stage(api(fake, sleeps), JOB, extractor(REPLY)[0])
    assert outcome.status == "published"
    assert sleeps == [3.0, 2.0, 4.0]
    assert fake.keys().count("PUT stages/extracting/items") == 4


def test_gives_up_after_five_tries():
    fake = FakeApi({"GET checkpoints": [Response(503, {"code": "processing_unavailable"})] * 5})
    with pytest.raises(ApiError) as caught:
        run_extracting_stage(api(fake, []), JOB, extractor()[0])
    assert caught.value.status == 503
    assert fake.keys() == ["GET checkpoints"] * 5


@pytest.mark.parametrize(
    "answer",
    [
        Response(409, {"code": "lease_lost"}),
        Response(401, {"code": "worker_unauthorized"}),
        # The Leader deleted the meeting while the job ran (ADR 043).
        Response(404, {"code": "processing_job_not_found"}),
    ],
)
def test_stops_at_once_when_the_lease_is_lost(answer):
    fake = FakeApi({"PUT stages/extracting/items": [answer]})
    with pytest.raises(LeaseLost):
        run_extracting_stage(api(fake), JOB, extractor(REPLY)[0])
    assert fake.keys()[-1] == "PUT stages/extracting/items"
    assert "POST stages/extracting/complete" not in fake.keys()


def test_fails_the_job_when_no_model_answers():
    fake = FakeApi()
    ex, _ = extractor(ModelUnavailable("quota", 3600.0))
    outcome = run_extracting_stage(api(fake), JOB, ex)
    assert outcome.status == "failed"
    method, path, body, _ = fake.calls[-1]
    assert (method, path) == ("POST", "fail")
    assert body["code"] == "extraction_unavailable" and body["stage"] == "extracting"
    assert "stages/extracting/items" not in [p for _, p, _, _ in fake.calls]


def test_the_stage_command_needs_a_worker_token(monkeypatch, tmp_path, capsys):
    monkeypatch.delenv("WORKER_API_TOKEN", raising=False)
    code = cli.main(
        [
            "--env-file",
            str(tmp_path / "missing.env"),
            "stage",
            "--api",
            "http://127.0.0.1:3001",
            "--job",
            JOB,
            "--worker-id",
            "worker-1",
            "--fencing-token",
            "7",
        ]
    )
    assert code == 2
    assert "WORKER_API_TOKEN" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("texts", "language", "expected"),
    [
        (["I will fix the login page by Monday."], None, "en"),
        (["هصلح صفحة الدخول يوم الاثنين"], None, "mixed"),
        (["هخلص الـ API قبل يوم الخميس", "تمام، وأنا هعمل deploy"], None, "mixed"),  # English terms in Arabic speech
        (["We ship on Thursday, please review the plan.", "تمام"], None, "en"),  # one Arabic word in English speech
        ([], None, "mixed"),
        (["I will fix the login page by Monday."], "mixed", "mixed"),  # an explicit choice wins
        (["هصلح صفحة الدخول يوم الاثنين"], "en", "en"),
    ],
)
def test_titles_follow_the_meeting_language(texts, language, expected):
    lines = [{"line": i, "speaker": "Sara", "text": text} for i, text in enumerate(texts, 1)]
    fake = FakeApi(
        {
            "GET transcript": [Response(200, {"jobId": JOB, "lines": lines, "withheldLineCount": 0})],
            "GET manifest": [Response(200, MANIFEST)],
        }
    )
    seen = []

    class Spy(Extractor):
        def run(self, meeting):
            seen.append(meeting.language)
            return super().run(meeting)

    options = {} if language is None else {"language": language}
    outcome = run_extracting_stage(api(fake), JOB, Spy(chain({"items": []})[0]), **options)
    assert outcome.status == "published"
    assert seen == [expected]


def test_an_english_meeting_asks_the_model_for_english_titles():
    fake = FakeApi({"GET manifest": [Response(200, MANIFEST)]})
    models, model = chain(REPLY)
    run_extracting_stage(api(fake), JOB, Extractor(models))
    assert model.calls[0][0] == system_prompt("en")


# -- the summarizing stage (ADR 033) ------------------------------------------------------------------

SUMMARY_REPLY = {
    "overview": "The team planned the synthetic report.",
    "topics": [
        {"title": "Synthetic report", "summary": "Sara sends it by Friday.", "evidence": [1]},
        {"title": "Made up", "summary": "Cites a line that does not exist.", "evidence": [99]},
    ],
    "next_steps": [{"text": "Send the synthetic report", "evidence": [1, 3]}],
}


def chain(*replies) -> tuple[ModelChain, ScriptedChat]:
    model = ScriptedChat(list(replies), "scripted:model")
    return ModelChain([model]), model


SUMMARY_REPLY_AR = {
    "overview": "خطط الفريق للتقرير.",
    "topics": [{"title": "التقرير", "summary": "سارة ترسله يوم الجمعة.", "evidence": [1]}],
    "next_steps": [],
}


# Translations of the main summary: entries are matched by "id" and carry no evidence of their own.
TRANSLATED_AR = {
    "overview": "خطط الفريق للتقرير.",
    "topics": [{"id": 1, "title": "التقرير", "summary": "سارة ترسله يوم الجمعة."}],
    "next_steps": [{"id": 1, "text": "إرسال التقرير"}],
}
TRANSLATED_EN = {
    "overview": "The team planned the report.",
    "topics": [{"id": 1, "title": "Report", "summary": "Sara sends it on Friday."}],
    "next_steps": [],
}


def published_summaries(fake: FakeApi) -> list[dict]:
    return [b for _, p, b, _ in fake.calls if p == "stages/summarizing/summary"]


def test_summarizes_in_both_languages_publishes_and_completes_the_stage():
    fake = FakeApi()
    models, model = chain(SUMMARY_REPLY, TRANSLATED_AR)
    outcome = run_summarizing_stage(api(fake), JOB, models, language="en")
    assert outcome.status == "published"
    assert (outcome.language, outcome.other_language) == ("en", "ar")
    assert (outcome.topics, outcome.next_steps) == (1, 1)
    assert fake.keys() == [
        "GET checkpoints",
        "POST stages/summarizing/start",
        "GET transcript",
        "PUT stages/summarizing/summary",
        "PUT stages/summarizing/summary",
        "POST stages/summarizing/complete",
    ]
    body, other = published_summaries(fake)
    assert (body["language"], body["isMain"]) == ("en", True)
    assert (other["language"], other["isMain"]) == ("ar", False)
    assert other["overview"] == "خطط الفريق للتقرير."
    assert body["overview"] == "The team planned the synthetic report."
    # The topic citing a line that is not in the transcript is dropped before publishing.
    assert body["topics"] == [{"title": "Synthetic report", "summary": "Sara sends it by Friday.", "evidence": [1]}]
    assert body["nextSteps"] == [{"text": "Send the synthetic report", "evidence": [1, 3]}]
    assert len(model.calls) == 2


def test_the_main_summary_follows_the_meeting_language():
    lines = [{"line": 1, "speaker": "Sara", "text": "هبعت التقرير يوم الجمعة"}]
    fake = FakeApi({"GET transcript": [Response(200, {"jobId": JOB, "lines": lines, "withheldLineCount": 0})]})
    outcome = run_summarizing_stage(api(fake), JOB, chain(SUMMARY_REPLY_AR, TRANSLATED_EN)[0])
    assert (outcome.language, outcome.other_language) == ("ar", "en")
    assert [(b["language"], b["isMain"]) for b in published_summaries(fake)] == [("ar", True), ("en", False)]


def test_both_languages_have_the_same_entries_order_and_evidence():
    steps = [{"text": "Send the report", "evidence": [1]}, {"text": "Use the plan", "evidence": [3]}]
    swapped = [{"id": 2, "text": "استخدام الخطة"}, {"id": 1, "text": "إرسال التقرير"}]
    fake = FakeApi()
    models, model = chain(SUMMARY_REPLY | {"next_steps": steps}, TRANSLATED_AR | {"next_steps": swapped})
    run_summarizing_stage(api(fake), JOB, models, language="en")
    main, other = published_summaries(fake)
    assert main["nextSteps"] == steps
    assert other["nextSteps"] == [
        {"text": "إرسال التقرير", "evidence": [1]},
        {"text": "استخدام الخطة", "evidence": [3]},
    ]
    assert other["topics"] == [{"title": "التقرير", "summary": "سارة ترسله يوم الجمعة.", "evidence": [1]}]
    # The second call sees the finished summary, not the transcript.
    assert "Use the plan" in model.calls[1][1] and "We agreed to use the synthetic plan." not in model.calls[1][1]


@pytest.mark.parametrize(
    "broken",
    [
        {"next_steps": []},  # lost a next step
        {"next_steps": [{"id": 1, "text": "إرسال التقرير"}, {"id": 2, "text": "حجز الغرفة"}]},  # added one
        {"next_steps": [{"id": 1, "text": ""}]},
        {"overview": ""},
    ],
)
def test_a_translation_that_changes_the_entries_is_not_published(broken):
    fake = FakeApi()
    models, model = chain(SUMMARY_REPLY, TRANSLATED_AR | broken, TRANSLATED_AR | broken)
    outcome = run_summarizing_stage(api(fake), JOB, models, language="en")
    assert (outcome.status, outcome.language, outcome.other_language) == ("published", "en", "")
    assert [b["language"] for b in published_summaries(fake)] == ["en"]
    assert len(model.calls) == 3  # asked once more


def test_a_translation_cannot_fill_in_what_the_main_summary_left_empty():
    empty = {"overview": "", "topics": [{"title": "Report", "summary": "", "evidence": [1]}]}
    fake = FakeApi()
    run_summarizing_stage(api(fake), JOB, chain(SUMMARY_REPLY | empty, TRANSLATED_AR)[0], language="en")
    main, other = published_summaries(fake)
    assert (main["overview"], main["topics"][0]["summary"]) == ("", "")
    assert (other["overview"], other["topics"]) == ("", [{"title": "التقرير", "summary": "", "evidence": [1]}])


def test_keeps_the_main_summary_when_no_model_answers_for_the_other_language():
    fake = FakeApi()
    models, _ = chain(SUMMARY_REPLY, ModelUnavailable("quota", 3600.0))
    outcome = run_summarizing_stage(api(fake), JOB, models)
    assert (outcome.status, outcome.language, outcome.other_language) == ("published", "en", "")
    assert [b["language"] for b in published_summaries(fake)] == ["en"]
    assert fake.keys()[-1] == "POST stages/summarizing/complete"


def test_a_second_summary_in_the_wrong_language_is_not_published():
    fake = FakeApi()
    models, model = chain(SUMMARY_REPLY, SUMMARY_REPLY, SUMMARY_REPLY)  # English, also when asked for Arabic
    outcome = run_summarizing_stage(api(fake), JOB, models)
    assert (outcome.status, outcome.language, outcome.other_language) == ("published", "en", "")
    assert [b["language"] for b in published_summaries(fake)] == ["en"]
    assert len(model.calls) == 3
    assert fake.keys()[-1] == "POST stages/summarizing/complete"


def test_the_job_fails_when_the_main_summary_stays_in_the_wrong_language():
    fake = FakeApi()
    models, _ = chain(SUMMARY_REPLY_AR, SUMMARY_REPLY_AR)
    outcome = run_summarizing_stage(api(fake), JOB, models, language="en")
    assert outcome.status == "failed"
    assert fake.calls[-1][2]["code"] == "summary_unavailable"
    assert published_summaries(fake) == []


def test_a_withheld_main_summary_skips_the_other_language():
    fake = FakeApi({"PUT stages/summarizing/summary": [Response(200, {"jobId": JOB, "withheld": True, "topics": 0})]})
    models, model = chain(SUMMARY_REPLY)
    outcome = run_summarizing_stage(api(fake), JOB, models)
    assert (outcome.result or {})["withheld"] is True
    assert len(model.calls) == len(published_summaries(fake)) == 1
    assert fake.keys()[-1] == "POST stages/summarizing/complete"


def test_an_empty_transcript_publishes_empty_summaries_without_a_model():
    fake = FakeApi({"GET transcript": [Response(200, {"jobId": JOB, "lines": [], "withheldLineCount": 0})]})
    models, model = chain()  # no reply left: a model call would fail
    outcome = run_summarizing_stage(api(fake), JOB, models)
    assert outcome.status == "published"
    assert model.calls == []
    bodies = published_summaries(fake)
    assert [b["language"] for b in bodies] == ["ar", "en"]
    assert all((b["overview"], b["topics"], b["nextSteps"]) == ("", [], []) for b in bodies)
    assert fake.keys()[-1] == "POST stages/summarizing/complete"


def test_an_already_complete_summary_stage_does_nothing():
    fake = FakeApi({"GET checkpoints": [Response(200, {"jobId": JOB, "stages": {"summarizing": {"completed": True}}})]})
    outcome = run_summarizing_stage(api(fake), JOB, chain()[0])
    assert outcome.status == "already_complete"
    assert fake.keys() == ["GET checkpoints"]


def test_fails_the_job_when_no_summary_model_answers():
    fake = FakeApi()
    models, _ = chain(ModelUnavailable("quota", 3600.0))
    outcome = run_summarizing_stage(api(fake), JOB, models)
    assert outcome.status == "failed"
    method, path, body, _ = fake.calls[-1]
    assert (method, path) == ("POST", "fail")
    assert body["code"] == "summary_unavailable" and body["stage"] == "summarizing"
    assert "stages/summarizing/summary" not in [p for _, p, _, _ in fake.calls]


def test_the_summary_stops_at_once_when_the_lease_is_lost():
    fake = FakeApi({"PUT stages/summarizing/summary": [Response(409, {"code": "lease_lost"})]})
    with pytest.raises(LeaseLost):
        run_summarizing_stage(api(fake), JOB, chain(SUMMARY_REPLY)[0])
    assert "POST stages/summarizing/complete" not in fake.keys()


def test_the_summarize_command_needs_a_worker_token(monkeypatch, tmp_path, capsys):
    monkeypatch.delenv("WORKER_API_TOKEN", raising=False)
    code = cli.main(
        [
            "--env-file",
            str(tmp_path / "missing.env"),
            "summarize",
            "--api",
            "http://127.0.0.1:3001",
            "--job",
            JOB,
            "--worker-id",
            "worker-1",
            "--fencing-token",
            "7",
        ]
    )
    assert code == 2
    assert "WORKER_API_TOKEN" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("command", "code"), [("stage", "extraction_unavailable"), ("summarize", "summary_unavailable")]
)
def test_the_commands_exit_with_4_after_failing_the_job(monkeypatch, tmp_path, capsys, command, code):
    fake = FakeApi()
    monkeypatch.setenv("WORKER_API_TOKEN", "t" * 40)
    monkeypatch.setattr(cli, "WorkerApi", lambda *_: api(fake))
    monkeypatch.setattr(cli, "build_chain", lambda _: chain(ModelUnavailable("quota", 3600.0))[0])
    claim = ["--api", "http://127.0.0.1:3001", "--job", JOB, "--worker-id", "worker-1", "--fencing-token", "7"]
    assert cli.main(["--env-file", str(tmp_path / "missing.env"), command, *claim]) == 4
    assert code in capsys.readouterr().out
    assert fake.calls[-1][2]["code"] == code


def test_items_are_published_and_saved_with_both_titles():
    fake = FakeApi()
    arabic = {"titles": [{"id": 1, "title": "إرسال الـ report"}, {"id": 2, "title": "استخدام الـ plan"}]}
    ex, model = extractor(REPLY, arabic)
    assert run_extracting_stage(api(fake), JOB, ex).status == "published"
    published = next(body for _, p, body, _ in fake.calls if p == "stages/extracting/items")["items"]
    assert published[0]["titles"] == {"en": "Send the synthetic report", "ar": "إرسال الـ report"}
    assert fake.stage["data"]["items"] == published
    assert len(model.calls) == 2


def test_items_are_published_when_no_model_translates_the_titles():
    fake = FakeApi()
    ex, _ = extractor(REPLY)
    assert run_extracting_stage(api(fake), JOB, ex).status == "published"
    published = next(body for _, p, body, _ in fake.calls if p == "stages/extracting/items")["items"]
    assert [item["titles"] for item in published] == [None, None]
