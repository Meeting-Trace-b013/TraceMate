from datetime import date

import pytest

from tracemate_extraction.dates import DATE, UNKNOWN, VAGUE, resolve_deadline


@pytest.mark.parametrize(
    ("words", "meeting_day", "expected"),
    [
        # The conventions of the Task 2.20 labels
        ("by Thursday", "2026-12-07", "2026-12-10"),
        ("بكرة", "2026-12-06", "2026-12-07"),
        ("يوم الخميس", "2026-12-06", "2026-12-10"),
        ("by tomorrow", "2026-12-10", "2026-12-11"),
        ("today", "2026-12-10", "2026-12-10"),
        ("by Sunday", "2026-12-10", "2026-12-13"),
        ("بعد بكرة", "2026-12-13", "2026-12-15"),
        ("آخر الأسبوع", "2026-12-13", "2026-12-17"),
        ("النهارده", "2026-12-13", "2026-12-13"),
        ("كمان يومين بالكتير", "2026-12-15", "2026-12-17"),
        ("لحد يوم 20", "2026-12-15", "2026-12-20"),
        ("next Thursday", "2026-12-15", "2026-12-17"),
        # Other common forms
        ("بكره", "2026-12-15", "2026-12-16"),
        ("وبكرة الصبح", "2026-12-15", "2026-12-16"),
        ("الخميس الجاي", "2026-12-10", "2026-12-17"),  # the same weekday means next week
        ("Thursday next week", "2026-12-15", "2026-12-24"),
        ("الخميس الأسبوع الجاي", "2026-12-13", "2026-12-24"),
        ("in 3 days", "2026-12-15", "2026-12-18"),
        ("خلال تلات أيام", "2026-12-15", "2026-12-18"),
        ("in two weeks", "2026-12-15", "2026-12-29"),
        ("كمان أسبوع", "2026-12-15", "2026-12-22"),
        ("end of the week", "2026-12-10", "2026-12-10"),  # said on a Thursday
        ("20/12", "2026-12-15", "2026-12-20"),
        ("December 20", "2026-12-15", "2026-12-20"),
        ("3 يناير", "2026-12-15", "2027-01-03"),
        ("the 5th", "2026-12-15", "2027-01-05"),  # already passed this month
        ("on the 31st", "2026-11-15", "2026-12-31"),  # skips a 30-day month
        ("2026-12-24", "2026-12-15", "2026-12-24"),
        ("يوم ٢٠", "2026-12-15", "2026-12-20"),  # Arabic-Indic digits
        # Spoken days before a month name (Task 3.12 meeting test)
        ("الخميس سبعتاشر ديسمبر", "2026-12-14", "2026-12-17"),
        ("يوم الحد عشرين ديسمبر", "2026-12-14", "2026-12-20"),
        ("قبل يوم عشرين ديسمبر", "2026-12-14", "2026-12-20"),
        ("يوم الاثنين واحد وعشرين ديسمبر", "2026-12-14", "2026-12-21"),
        ("يوم الجمعة ثمانية عشر ديسمبر", "2026-12-14", "2026-12-18"),
        ("اتنين وعشرين ديسمبر", "2026-12-14", "2026-12-22"),
        ("Thursday December 17", "2026-12-14", "2026-12-17"),
    ],
)
def test_resolves_spoken_deadlines(words, meeting_day, expected):
    r = resolve_deadline(words, date.fromisoformat(meeting_day))
    assert r.kind == DATE
    assert r.date == date.fromisoformat(expected)


@pytest.mark.parametrize("words", ["next week", "الأسبوع الجاي", "soon", "قريب", "بعدين", "next month"])
def test_vague_words_give_no_date(words):
    r = resolve_deadline(words, date(2026, 12, 15))
    assert (r.kind, r.date) == (VAGUE, None)


@pytest.mark.parametrize("words", ["", None, "whenever it works", "2026-02-30"])
def test_unreadable_words_give_no_date(words):
    r = resolve_deadline(words, date(2026, 12, 15))
    assert (r.kind, r.date) == (UNKNOWN, None)


@pytest.mark.parametrize(
    "words",
    [
        "يوم الخميس 17 سبتمبر",  # misheard month: 17 September 2027 is a Friday
        "Friday December 17",  # 17 December 2026 is a Thursday
        "الخميس تمنتاشر ديسمبر",
    ],
)
def test_a_weekday_that_disagrees_with_the_date_gives_no_date(words):
    r = resolve_deadline(words, date(2026, 12, 14))
    assert (r.kind, r.date, r.rule) == (UNKNOWN, None, "weekday conflicts with date")


@pytest.mark.parametrize("words", ["خمسه", "كمان خمسه ايام", "تلات حاجات"])
def test_a_spoken_number_without_a_month_is_not_a_date(words):
    r = resolve_deadline(words, date(2026, 12, 14))
    assert r.rule != "month and day"
