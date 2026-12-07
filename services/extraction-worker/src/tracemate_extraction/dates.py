"""Deterministic deadline resolution (Task 2.22, FR-029).

The model copies the deadline words as spoken ("by Thursday", "بكرة", "يوم 20"). This code turns
them into a date from the meeting date, so no date arithmetic is left to the model.

The meeting date is already the local calendar date (Africa/Cairo, provisional), so no time zone
conversion happens here. Conventions, matching the Task 2.20 labels:

    today / النهارده                      meeting day
    tomorrow / بكرة                       +1 day
    day after tomorrow / بعد بكرة          +2 days
    in N days / كمان يومين / خلال 3 أيام     +N days (a week = 7)
    Thursday / next Thursday / الخميس      the next Thursday after the meeting day (same weekday: +7)
    Thursday next week / الخميس الأسبوع الجاي  that weekday in the week starting next Sunday
    end of the week / آخر الأسبوع           the coming Thursday, the end of the Egyptian work week
    the 20th / يوم 20 / 20/12 / December 20  that date, rolled to the next month or year if passed
    next week / soon / later / قريب / بعدين  vague: no date, the reviewer decides
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, timedelta

from .text import normalize

DATE = "date"
VAGUE = "vague"
UNKNOWN = "unknown"


@dataclass(frozen=True)
class Resolution:
    kind: str  # date | vague | unknown
    date: date | None = None
    rule: str = ""


# Python weekday(): Monday = 0. Patterns run on normalized text (ة -> ه, أ/إ/آ -> ا).
_WEEKDAYS = {
    0: r"monday|يوم الاتنين|يوم الاثنين|الاتنين الجاي|الاثنين الجاي|الاتنين اللي جاي",
    1: r"tuesday|التلات|الثلاثاء|التلاتاء",
    2: r"wednesday|الاربع|الاربعاء|الاربعا",
    3: r"thursday|thurs|الخميس|خميس",
    4: r"friday|الجمعه",
    5: r"saturday|السبت",
    6: r"sunday|الاحد|يوم الحد|الحد الجاي",
}
_MONTHS = {
    1: r"january|jan|يناير",
    2: r"february|feb|فبراير",
    3: r"march|mar|مارس",
    4: r"april|apr|ابريل",
    5: r"may|مايو",
    6: r"june|jun|يونيو|يونيه",
    7: r"july|jul|يوليو|يوليه",
    8: r"august|aug|اغسطس",
    9: r"september|sept|sep|سبتمبر",
    10: r"october|oct|اكتوبر",
    11: r"november|nov|نوفمبر",
    12: r"december|dec|ديسمبر",
}
_NUMBER_WORDS = {
    "one": 1, "a": 1, "an": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
    "eight": 8, "nine": 9, "ten": 10, "واحد": 1, "اتنين": 2, "اثنين": 2, "تلات": 3, "تلاته": 3, "ثلاث": 3,
    "ثلاثه": 3, "اربع": 4, "اربعه": 4, "خمس": 5, "خمسه": 5, "ست": 6, "سته": 6, "سبع": 7, "سبعه": 7,
    "تمن": 8, "تمانيه": 8, "تسع": 9, "تسعه": 9, "عشر": 10, "عشره": 10,
}  # fmt: skip

_TOMORROW = r"tomorrow|tmrw|بكره|بكرا|غدا|بكرة"
_NEXT_WEEK = r"next week|الاسبوع الجاي|الاسبوع اللي جاي"
_VAGUE = (
    r"next week|next month|soon|later|asap|as soon as possible|sometime|at some point|eventually|"
    r"الاسبوع الجاي|الاسبوع اللي جاي|الشهر الجاي|قريب|قريبا|بعدين|في اقرب وقت|وقت ما|لما نقدر|after the"
)


def _has(pattern: str, text: str) -> re.Match | None:
    # An attached Arabic conjunction or preposition still matches: "وبكره", "لبكره".
    return re.search(rf"(?<!\w)[وفلب]?(?:{pattern})(?!\w)", text)


def _weekday(text: str) -> int | None:
    for wd, pattern in _WEEKDAYS.items():
        if _has(pattern, text):
            return wd
    return None


def _next_weekday(day: date, weekday: int) -> date:
    return day + timedelta(days=(weekday - day.weekday()) % 7 or 7)


def _day_of_month(day: date, dom: int, month: int | None = None) -> date | None:
    year, mon = day.year, month or day.month
    for _ in range(13):
        try:
            candidate = date(year, mon, dom)
        except ValueError:  # 31 in a 30-day month: try the next month
            candidate = None
        if candidate and candidate >= day:
            return candidate
        if month:  # an explicit month that already passed this year: next year
            year += 1
        else:
            mon, year = (1, year + 1) if mon == 12 else (mon + 1, year)
    return None


def _count(token: str) -> int | None:
    if token.isdigit():
        return int(token)
    return _NUMBER_WORDS.get(token)


def resolve_deadline(text: str | None, meeting_day: date) -> Resolution:
    """Resolve the spoken deadline words against the meeting's local date."""
    t = normalize(text)
    if not t:
        return Resolution(UNKNOWN)

    iso = re.search(r"(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)", t)
    if iso:
        try:
            return Resolution(DATE, date(int(iso[1]), int(iso[2]), int(iso[3])), "iso date")
        except ValueError:
            return Resolution(UNKNOWN)

    if _has(r"day after tomorrow|بعد بكره|بعد بكرا|بعد غد", t):
        return Resolution(DATE, meeting_day + timedelta(days=2), "day after tomorrow")
    if _has(_TOMORROW, t):
        return Resolution(DATE, meeting_day + timedelta(days=1), "tomorrow")
    if _has(r"today|tonight|end of (?:the )?day|eod|النهارده|انهارده|النهارد|النهاردا|الليله|اليوم ده|اخر اليوم", t):
        return Resolution(DATE, meeting_day, "today")

    # "in two days", "within 3 days", "كمان يومين", "خلال تلات أيام", "بعد أسبوع"
    if _has(r"(?:in|within|كمان|خلال|بعد|في خلال) (?:يومين)", t):
        return Resolution(DATE, meeting_day + timedelta(days=2), "in N days")
    m = re.search(r"(?:in|within|كمان|خلال|بعد|في خلال) (\w+) (days?|weeks?|ايام|يوم|اسابيع|اسبوع)(?!\w)", t)
    if m and (n := _count(m[1])):
        days = n * 7 if m[2].startswith(("week", "اسبوع", "اسابيع")) else n
        return Resolution(DATE, meeting_day + timedelta(days=days), "in N days")
    if _has(r"(?:in|within) a week|(?:كمان|خلال|بعد) (?:اسبوع|اسبوعين)", t):
        weeks = 2 if "اسبوعين" in t else 1
        return Resolution(DATE, meeting_day + timedelta(days=7 * weeks), "in N weeks")

    weekday = _weekday(t)
    if weekday is not None:
        if _has(_NEXT_WEEK, t):
            next_sunday = _next_weekday(meeting_day, 6)
            return Resolution(DATE, next_sunday + timedelta(days=(weekday - 6) % 7), "weekday next week")
        return Resolution(DATE, _next_weekday(meeting_day, weekday), "weekday")

    if _has(r"end of (?:the |this )?week|by the end of the week|اخر الاسبوع|اخر الاسبوع ده|نهايه الاسبوع", t):
        days = (3 - meeting_day.weekday()) % 7  # Thursday; the meeting day itself if it is a Thursday
        return Resolution(DATE, meeting_day + timedelta(days=days), "end of week")

    # Month names: "December 20", "20 December", "20 ديسمبر"
    for month, pattern in _MONTHS.items():
        m = re.search(rf"(?<!\w)(\d{{1,2}})(?:st|nd|rd|th)? (?:of )?(?:{pattern})(?!\w)", t) or re.search(
            rf"(?<!\w)(?:{pattern}) (\d{{1,2}})(?:st|nd|rd|th)?(?!\w)", t
        )
        if m and 1 <= int(m[1]) <= 31:
            found = _day_of_month(meeting_day, int(m[1]), month)
            return Resolution(DATE, found, "month and day") if found else Resolution(UNKNOWN)

    # Day/month as written in Egypt: 20/12, 20-12
    m = re.search(r"(?<!\d)(\d{1,2})[/-](\d{1,2})(?![\d/-])", t)
    if m and 1 <= int(m[1]) <= 31 and 1 <= int(m[2]) <= 12:
        found = _day_of_month(meeting_day, int(m[1]), int(m[2]))
        return Resolution(DATE, found, "day/month") if found else Resolution(UNKNOWN)

    # Day of the month: "يوم 20", "the 20th", "on the 20th", "by 20th"
    m = re.search(r"(?:يوم|the|on|by|before|قبل|لحد|ل) (\d{1,2})(?:st|nd|rd|th)?(?!\d)", t) or re.search(
        r"(?<!\d)(\d{1,2})(?:st|nd|rd|th)(?!\w)", t
    )
    if m and 1 <= int(m[1]) <= 31:
        found = _day_of_month(meeting_day, int(m[1]))
        return Resolution(DATE, found, "day of month") if found else Resolution(UNKNOWN)

    if _has(_VAGUE, t):
        return Resolution(VAGUE, rule="vague")
    return Resolution(UNKNOWN)
