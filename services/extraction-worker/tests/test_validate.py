import pytest

from tests.helpers import MANIFEST, meeting
from tracemate_extraction.meeting import load_manifest
from tracemate_extraction.validate import (
    Draft,
    check,
    check_all,
    check_labels,
    drafts_from,
    match_member,
    merge_duplicates,
)

LINES = [
    ("Sara", "Lina, can you write the tests by Thursday?"),
    ("Lina", "Yes, I will write them by Thursday."),
    ("Omar", "The database keeps timing out."),
    ("Sara", "Someone needs to book the demo room next week."),
]


def test_evidence_lines_must_exist_in_the_transcript():
    item = check(Draft("task", "Write tests", owner="Lina", evidence=[1, 2, 40]), meeting(LINES))
    assert item.evidence_lines == [1, 2]
    assert "evidence_lines_dropped" in item.flags
    assert item.status == "proposed"


def test_an_item_without_valid_evidence_is_unclear():
    item = check(Draft("decision", "Use PostgreSQL", evidence=[99]), meeting(LINES))
    assert item.evidence_lines == []
    assert "no_evidence" in item.flags
    assert item.status == "unclear"
    assert check(Draft("decision", "Use PostgreSQL"), meeting(LINES)).status == "unclear"


def test_owner_matches_members_with_spelling_variants_and_first_names():
    members = ["نور", "Sara Ali", "يوسف"]
    assert match_member("نُور", members) == "نور"
    assert match_member("sara", members) == "Sara Ali"
    assert match_member("Sara Ali", members) == "Sara Ali"
    assert match_member("Omar", members) is None
    assert match_member("", members) is None
    assert match_member("Sara", ["Sara Ali", "Sara Omar"]) is None  # ambiguous first name


def test_an_owner_who_is_not_a_member_is_kept_as_a_mention_for_review():
    item = check(Draft("task", "Design the logo", owner="the designer", evidence=[1]), meeting(LINES))
    assert item.owner is None
    assert item.owner_mention == "the designer"
    assert "owner_not_member" in item.flags
    assert "owner_missing" not in item.flags


def test_a_mention_that_is_a_member_becomes_the_owner():
    item = check(Draft("task", "Write tests", owner_mention="lina", evidence=[1, 2]), meeting(LINES))
    assert (item.owner, item.owner_mention, item.flags) == ("Lina", None, [])


def test_a_task_without_owner_is_flagged():
    item = check(Draft("task", "Book the demo room", deadline_text="next week", evidence=[4]), meeting(LINES))
    assert item.owner is None
    assert item.deadline is None
    assert item.flags == ["owner_missing", "deadline_vague"]


def test_group_items_have_no_owner_or_deadline():
    item = check(
        Draft("problem", "Database timeouts", owner="Omar", deadline_text="by Thursday", severity="high", evidence=[3]),
        meeting(LINES),
    )
    assert (item.owner, item.deadline, item.deadline_text, item.severity) == (None, None, None, "high")
    assert item.flags == []


def test_deadline_is_computed_in_code_from_the_spoken_words():
    item = check(
        Draft("task", "Write tests", owner="Lina", deadline_text="by Thursday", evidence=[1, 2]), meeting(LINES)
    )
    assert item.deadline == "2026-12-10"  # the meeting is on Monday 2026-12-07
    assert item.flags == []


def test_deadline_flags():
    m = meeting(LINES)
    unresolved = check(Draft("task", "Tests", owner="Lina", deadline_text="whenever", evidence=[1]), m)
    assert unresolved.deadline is None
    assert "deadline_unresolved" in unresolved.flags
    assert "deadline_not_in_evidence" in unresolved.flags
    past = check(Draft("task", "Tests", owner="Lina", deadline_text="2026-12-01", evidence=[1]), m)
    assert past.deadline == "2026-12-01"
    assert "deadline_in_past" in past.flags


def test_a_clock_time_alone_is_flagged_for_review():
    m = meeting([("Lina", "I will send it by 3 pm.")])
    item = check(Draft("task", "Send the file", owner="Lina", deadline_text="by 3 pm", evidence=[1]), m)
    assert (item.deadline, item.flags) == (None, ["deadline_unresolved"])


def test_repeats_merge_only_for_the_same_type_and_owner():
    drafts = [
        Draft("task", "Review the pull request", owner="Lina", evidence=[1]),
        Draft("task", "Review the pull request", owner="Omar", evidence=[2]),
        Draft("task", "Review the pull request.", owner="Lina", deadline_text="by Thursday", evidence=[2]),
        Draft("problem", "Review the pull request", evidence=[3]),
    ]
    items = check_all(drafts, meeting(LINES))
    assert [(i.type, i.owner, i.evidence_lines) for i in items] == [
        ("task", "Lina", [1, 2]),
        ("task", "Omar", [2]),
        ("problem", None, [3]),
    ]
    assert items[0].deadline == "2026-12-10"  # taken from the repeat


def test_model_json_is_read_defensively():
    drafts = drafts_from(
        {
            "items": [
                {
                    "type": "TASK",
                    "title": "Write tests",
                    "owner": "null",
                    "evidence": ["L1", "line 2"],
                    "confidence": 3,
                },
                {"type": "meeting", "title": "Not a type"},
                {"type": "decision", "title": "  "},
                "not an object",
                {"type": "problem", "title": "Timeouts", "severity": "HIGH", "evidence": 3, "confidence": 0.7},
            ]
        }
    )
    assert [(d.type, d.owner, d.evidence, d.confidence) for d in drafts] == [
        ("task", None, [1, 2], 1.0),
        ("problem", None, [3], 0.7),
    ]
    assert drafts[1].severity == "high"
    assert drafts_from({}) == []


def test_the_synthetic_labels_pass_the_same_checks():
    for ref in load_manifest(MANIFEST).meetings:
        assert check_labels(ref.expected(), ref.load()) == [], ref.id


def test_label_problems_are_reported():
    m = meeting(LINES)
    items = [
        {"type": "task", "title": "x", "owner": "Mona", "deadline": "2026-12-01", "evidenceLines": [9]},
        {"type": "idea", "title": "", "owner": None, "deadline": "Thursday", "evidenceLines": []},
    ]
    problems = check_labels(items, m)
    assert len(problems) == 7
    assert any("Mona" in p for p in problems)
    assert any("before the meeting" in p for p in problems)


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("Write chapter 3 of the report", "Write chapter 4 of the report"),
        ("Fix the login page", "Fix the logout page"),
        ("Move the files from staging to production", "Move the files from production to staging"),
        ("اكتب الفصل ٣ من التقرير", "اكتب الفصل ٤ من التقرير"),
        ("تصليح شاشة الدفع", "تصليح شاشة الرفع"),  # payment and upload: one letter apart
    ],
)
def test_different_work_for_the_same_owner_stays_apart(first, second):
    drafts = [Draft("task", first, owner="Lina", evidence=[1]), Draft("task", second, owner="Lina", evidence=[2])]
    assert [i.title for i in check_all(drafts, meeting(LINES))] == [first, second]


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("Write chapter 3 of the report", "write chapter ٣ of report."),
        ("Write the tests", "Write test"),
        ("اكتب الفصل 3 من التقرير", "اكتب فصل ٣ من التقرير"),
        ("تصليح شاشة الـ login", "تصليح الشاشة login"),
    ],
)
def test_the_same_work_said_twice_is_merged(first, second):
    drafts = [Draft("task", first, owner="Lina", evidence=[1]), Draft("task", second, owner="Lina", evidence=[2])]
    assert [(i.title, i.evidence_lines) for i in check_all(drafts, meeting(LINES))] == [(first, [1, 2])]


# ---------- a deadline that changes during the meeting (Monday 2026-12-07) ----------
CHANGED = [
    ("Sara", "Lina, write the tests by Thursday."),
    ("Lina", "By Thursday, fine."),
    ("Sara", "Sorry, make the tests Sunday."),
    ("Lina", "Then I will finish the tests next week."),
    ("Sara", "Not Tuesday, the tests are due Wednesday."),
    ("Sara", "OK, keep Thursday for the tests."),
]


def task_due(words, *evidence):
    return Draft("task", "Write the tests", owner="Lina", deadline_text=words, evidence=list(evidence))


@pytest.mark.parametrize(
    ("drafts", "deadline", "words", "flags"),
    [
        # The later one wins, also when the model lists it first
        ([task_due("by Thursday", 1), task_due("Sunday", 3)], "2026-12-13", "Sunday", ["deadline_changed"]),
        ([task_due("Sunday", 3), task_due("by Thursday", 1)], "2026-12-13", "Sunday", ["deadline_changed"]),
        # The line with the deadline words decides, not another cited line
        ([task_due("by Thursday", 1, 5), task_due("Sunday", 3)], "2026-12-13", "Sunday", ["deadline_changed"]),
        # A line that is not in the transcript cannot decide
        (
            [task_due("by Thursday", 1, 99), task_due("Sunday", 3)],
            "2026-12-13",
            "Sunday",
            ["evidence_lines_dropped", "deadline_changed"],
        ),
        # The same day in other words is not a change
        ([task_due("by Thursday", 1), task_due("Thursday", 2)], "2026-12-10", "Thursday", []),
        # Changed, then changed back
        (
            [task_due("by Thursday", 1), task_due("Thursday", 6), task_due("Sunday", 3)],
            "2026-12-10",
            "Thursday",
            ["deadline_changed"],
        ),
        # Only one of them has a deadline
        ([task_due(None, 1), task_due("Sunday", 3)], "2026-12-13", "Sunday", []),
        ([task_due("Sunday", 3), task_due(None, 4)], "2026-12-13", "Sunday", []),
        # The later one is not clear: no date
        (
            [task_due("by Thursday", 1), task_due("next week", 4)],
            None,
            "next week",
            ["deadline_changed", "deadline_vague"],
        ),
        # Changed twice
        (
            [task_due("Wednesday", 5), task_due("by Thursday", 1), task_due("Sunday", 3)],
            "2026-12-09",
            "Wednesday",
            ["deadline_changed"],
        ),
    ],
)
def test_a_deadline_changed_later_in_the_meeting(drafts, deadline, words, flags):
    [item] = check_all(drafts, meeting(CHANGED))
    assert (item.deadline, item.deadline_text, item.flags) == (deadline, words, flags)
    assert set(item.evidence_lines) == {n for d in drafts for n in d.evidence if n != 99}


def test_a_deadline_corrected_in_the_same_line():
    m = meeting([("Sara", "Lina, the tests by Thursday, no wait, by Sunday.")])
    [item] = check_all([task_due("by Sunday", 1), task_due("by Thursday", 1)], m)
    assert (item.deadline, item.flags) == ("2026-12-13", ["deadline_changed"])


def test_reads_the_progress_status_of_progress_items_only():
    # FR-029: the status a progress report implies, for the server's status suggestion.
    drafts = drafts_from(
        {
            "items": [
                {"type": "progress", "title": "Login page", "progress_status": "Done", "evidence": [1]},
                {"type": "progress", "title": "Report", "progress_status": "in progress", "evidence": [1]},
                {"type": "progress", "title": "Design", "progress_status": "finished", "evidence": [1]},
                {"type": "task", "title": "Slides", "progress_status": "done", "evidence": [1]},
            ]
        }
    )
    assert [d.progress_status for d in drafts] == ["done", "in_progress", None, None]
    m = meeting([("Omar", "I finished the login page")])
    assert check(drafts[0], m).to_dict()["progressStatus"] == "done"
    assert check(drafts[3], m).to_dict()["progressStatus"] is None


def test_a_repeated_progress_report_keeps_the_status_said_last():
    m = meeting([("Omar", "I started the login page"), ("Mona", "OK"), ("Omar", "The login page is finished")])

    def report(status, line):
        item = {"type": "progress", "title": "Login page", "owner": "Omar", "evidence": [line]}
        return {**item, "progress_status": status}

    for items in ([report("in_progress", 1), report("done", 3)], [report("done", 3), report("in_progress", 1)]):
        [merged] = merge_duplicates(drafts_from({"items": items}), m)
        assert merged.progress_status == "done"
