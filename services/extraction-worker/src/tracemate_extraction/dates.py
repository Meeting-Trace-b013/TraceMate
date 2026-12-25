"""Deterministic deadline resolution (Task 2.22, FR-029).

The model copies the deadline words as spoken ("by Thursday", "بكرة", "يوم 20"). This code turns
them into a date from the meeting date, so no date arithmetic is left to the model.

The meeting date is already the local calendar date (Africa/Cairo, provisional), so no time zone
conversion happens here. The words are read in three steps:

    1. _to_english   Arabic time words become English ones: "قبل الخميس بيوم" -> "before thursday by 1 day".
                     Clock times are removed, because only the day is stored.
    2. _find_days    every day in the text is replaced by its date: "before <17 Dec> by 1 day", and then
                     a count from a day is worked out: "<16 Dec>".
    3. resolve_deadline   exactly one date left: that is the deadline. Two different dates, "or", or a day
                     that is only a starting point ("not before Sunday"): no date, the reviewer decides.

Conventions, matching the Task 2.20 labels:

    today / النهارده                        meeting day
    in N days / كمان يومين / خلال 3 أيام       +N days (a week = 7); hours only in whole days (48 = 2 days)
    Thursday / next Thursday / الخميس        the next Thursday after the meeting day (same weekday: +7)
    Thursday next week / الخميس الأسبوع الجاي  that weekday in the week starting next Sunday
    الخميس بعد الجاي                         the Thursday after the next one
    this week / end of the week / آخر الأسبوع  the coming Thursday, the end of the Egyptian work week
    start of the week / أول الأسبوع          the coming Sunday
    end of the month / آخر الشهر / آخر يناير   the last day of that month
    the 20th / يوم 20 / 20/12 / December 20  that date, rolled to the next month or year if passed
    Thursday 17 December                    the date; when its weekday is another day, no date
    the day before Thursday / بعد الخميس بيوم  counted from that day; no date if it is before the meeting
    from Sunday to Thursday / من الأحد للخميس  the last day
    by 3 pm / by 3 / الساعة 3               a clock time alone: no date
    next week / soon / later / قريب / بعدين  vague: no date, the reviewer decides
"""

from __future__ import annotations

import calendar
import re
from collections.abc import Callable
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


# ---------- step 1: one language, no clock times ----------
# Arabic is written as text.normalize leaves it: ة -> ه, أ/إ/آ -> ا, ى -> ي.
_UNITS_AR = {
    "واحد": 1, "اتنين": 2, "اثنين": 2, "تلاته": 3, "ثلاثه": 3, "اربعه": 4, "خمسه": 5, "سته": 6,
    "سبعه": 7, "تمانيه": 8, "ثمانيه": 8, "تسعه": 9,
}  # fmt: skip
_NUMBERS_AR = _UNITS_AR | {
    "تلات": 3, "تلت": 3, "ثلاث": 3, "اربع": 4, "خمس": 5, "ست": 6, "سبع": 7, "تمن": 8, "تسع": 9, "عشر": 10,
    "عشره": 10, "حداشر": 11, "احداشر": 11, "اتناشر": 12, "اطناشر": 12, "تلتاشر": 13, "تلطاشر": 13,
    "اربعتاشر": 14, "اربعطاشر": 14, "خمستاشر": 15, "خمسطاشر": 15, "ستاشر": 16, "سطاشر": 16,
    "سبعتاشر": 17, "سبعطاشر": 17, "تمنتاشر": 18, "تمنطاشر": 18, "تمانتاشر": 18, "تسعتاشر": 19,
    "تسعطاشر": 19, "عشرين": 20, "تلاتين": 30, "ثلاثين": 30, "واحد وتلاتين": 31, "واحد وثلاثين": 31,
    "احدي عشر": 11, "اثني عشر": 12, "اثنا عشر": 12, "ثلاثه عشر": 13, "اربعه عشر": 14, "خمسه عشر": 15,
    "سته عشر": 16, "سبعه عشر": 17, "ثمانيه عشر": 18, "تسعه عشر": 19,
}  # fmt: skip
_NUMBERS_AR |= {f"{word} وعشرين": 20 + n for word, n in _UNITS_AR.items()}
_NUMBERS_EN = {
    "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
    "seventeen": 17, "eighteen": 18, "nineteen": 19, "twenty": 20, "thirty": 30,
}  # fmt: skip
_ORDINALS_EN = {
    "first": 1, "second": 2, "third": 3, "fourth": 4, "fifth": 5, "sixth": 6, "seventh": 7, "eighth": 8,
    "ninth": 9, "tenth": 10, "eleventh": 11, "twelfth": 12, "fifteenth": 15, "twentieth": 20,
    "twenty first": 21, "twenty second": 22, "twenty third": 23, "twenty fourth": 24, "twenty fifth": 25,
    "thirtieth": 30, "thirty first": 31,
}  # fmt: skip
_WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]  # date.weekday() order
_MONTHS = [name.lower() for name in calendar.month_name][1:]
_WEEKDAY = "|".join(_WEEKDAYS)
_MONTH = "|".join(_MONTHS)


def _any(words) -> str:
    return "|".join(sorted(words, key=len, reverse=True))


_NUMBER_AR = _any(_NUMBERS_AR)
_UNIT_AR = "ايام|يوم|اسابيع|اسبوع|شهور|اشهر|شهر|ساعات|ساعه"

# These four are also "both", "limit", "the three" and "the four": "الاتنين دول", "الحد الأقصى", "التلات ملفات".
# They are weekdays after "يوم", at the end of the words, or before another time word.
_IS_WEEKDAY = (
    r"(?=$| (?:next|this|after|before|week|end|by|or|not|to|قبل|بعد|او|ولا|مش|\d+|ان شاء|باذن|الموافق|"
    r"الصبح|الضهر|الظهر|العصر|المغرب|بالليل|بدري|بالكتير|الساعه|علي|وال\w+)(?!\w))"
)
_NOT_A_COUNT = r"(?<!احنا )(?<!هما )(?<!انتو )(?<!من )(?<!ين )(?<!ات )"  # "احنا الاتنين", "الملفات التلات"


def _double(name: str) -> str:
    return rf"(?<=يوم )(?:{name})|{_NOT_A_COUNT}(?:{name}){_IS_WEEKDAY}"


# A preposition written as part of the next word is split from it.
_ATTACHED = [
    (r"لل(?=(?:احد|حد|اتنين|اثنين|تلات|تلاتاء|اربع|اربعاء|خميس|جمعه|سبت)(?!\w))", "to ال"),
    (r"عال(?=(?:احد|حد|اتنين|اثنين|تلات|تلاتاء|اربع|اربعاء|خميس|جمعه|سبت)(?!\w))", "by ال"),
    (r"ب(?=(?:يومين|اسبوع|اسبوعين|شهر|شهرين|(?:NUMBER_AR|\d+) (?:UNIT_AR))(?!\w))", "by "),
]
# In order: a longer phrase comes before the words inside it.
_ARABIC = [
    # Two counts ("يومين تلاته") name no single day
    (r"يوم(?: او)? يومين|يومين(?: او)? تلاته?", "few days"),
    (r"اسبوع(?: او)? اسبوعين|اسبوعين(?: او)? تلاته?", "few weeks"),
    (r"لحد|لغايه|حتي|الي", "to"),
    (r"من(?= .*(?<!\w)to )", "from"),
    (r"شهر(?= MONTH)", ""),
    (r"شهر (\d{1,2}|NUMBER_AR)(?! (?:UNIT_AR))", lambda m: _MONTHS[_number(m[1]) - 1] if _number(m[1]) <= 12 else m[0]),
    (r"اخر يوم(?: في| من)?(?= (?:الاسبوع|الشهر|السنه|MONTH)(?!\w))", "اخر"),
    (r"النهارده|انهارده|النهاردا|انهاردا|النهارد|الليله|اليوم ده|حالا|دلوقتي", "today"),
    (r"بعد بعد (?:بكره|بكرا|غدا?)", "in 3 days"),
    (r"بعد (?:بكره|بكرا|غدا?)", "day after tomorrow"),
    (r"بكره|بكرا|غدا", "tomorrow"),
    (r"اخر (?:اليوم|النهار)", "end of day"),
    (r"(?:اللي )?بعد (?:الجاي|الجايه|اللي جاي|القادم)|اللي بعده|اللي بعديه", "after next"),
    (r"الجاي|الجايه|الجايين|اللي جاي|اللي جايه|القادم|القادمه|المقبل", "next"),
    (r"ده|دي", "this"),
    (r"الاسبوع (next|this|after next)", r"\1 week"),
    (r"الشهر (next|this|after next)", r"\1 month"),
    (r"السنه (next|this)", r"\1 year"),
    (r"(?:اخر|نهايه)(?= (?:الاسبوع|الشهر|السنه|next|this|MONTH))", "end of"),
    (r"اول يوم(?: في| من)?(?= (?:الاسبوع|الشهر|السنه|MONTH)(?!\w))", "اول"),
    (r"(?:اول|بدايه)(?= (?:الاسبوع|الشهر|السنه|next|this|MONTH))", "start of"),
    (r"(?:نص|منتصف)(?= (?:الاسبوع|الشهر|السنه|next|this|MONTH))", "middle of"),
    (r"الاسبوع", "week"),
    (r"الشهر", "month"),
    (r"السنه", "year"),
    # Counts: "يومين", "تلات ايام", "التلات ايام", and "بيوم" ("by one day")
    (r"بيوم(?: واحد)?(?! \d)", "by 1 day"),
    (r"(?:في )?(?:خلال|ظرف|غضون)|كمان", "in"),
    (r"(?:نص|ربع|تلت) ساعه", "minutes"),
    (r"في(?= (?:يومين|يوم واحد|اسبوع|اسبوعين|شهر|شهرين|(?:NUMBER_AR|\d+) (?:UNIT_AR)))", "in"),
    (r"يوم واحد(?! و?(?:NUMBER_AR|MONTH))", "1 day"),
    (r"يومين", "2 days"),
    (r"اسبوعين", "2 weeks"),
    (r"شهرين", "2 months"),
    (r"(?:ال)?(NUMBER_AR)(?= (?:UNIT_AR)(?!\w))", lambda m: str(_NUMBERS_AR[m[1]])),
    # Days of the month: "يوم خمستاشر", "يوم خمسه واحد" (5/1), "سبعتاشر ديسمبر". "يوم اتنين" may be Monday.
    (r"يوم (NUMBER_AR|\d+) (NUMBER_AR)(?! (?:UNIT_AR|MONTH))", lambda m: f"day {_number(m[1])}/{_number(m[2])}"),
    (r"(NUMBER_AR)(?= (?:MONTH)(?!\w))", lambda m: str(_NUMBERS_AR[m[1]])),
    (r"يوم (?!(?:اتنين|اثنين)(?!\w))(NUMBER_AR)", lambda m: f"day {_NUMBERS_AR[m[1]]}"),
    # Weekdays
    (_double("الاتنين|الاثنين"), "monday"),
    (r"التلاتاء|الثلاثاء|" + _double("التلات"), "tuesday"),
    (r"الاربعاء|الاربعا|" + _double("الاربع"), "wednesday"),
    (r"الخميس|خميس", "thursday"),
    (r"الجمعه", "friday"),
    (r"السبت", "saturday"),
    (r"الاحد|" + _double("الحد"), "sunday"),
    (r"من(?= (?:day )?(?:today|tomorrow|WEEKDAY|\d))", "from"),
    (r"كل(?= (?:يوم|اسبوع|شهر|WEEKDAY))", "every"),
    (r"بين", "between"),
    (r"اللي فات|اللي فاتت|الماضي|الماضيه", "ago"),
    # The small words that change the meaning
    (r"^اليوم$", "today"),
    (r"اليوم(?: اللي)?", "the day"),
    (r"يوم(?= قبل)", "1 day"),
    (r"دقايق|دقائق|دقيقه|دقيقتين", "minutes"),
    (r"ايام|يوم", "day"),
    (r"(?<!\d )اسبوع", "1 week"),
    (r"(?<!\d )شهر", "1 month"),
    (r"اسابيع|اسبوع", "week"),
    (r"شهور|اشهر|شهر", "month"),
    (r"ساعات|ساعه", "hours"),
    (r"قبل", "before"),
    (r"بعد", "after"),
    (r"مش|بدل", "not"),
    (r"او|ولا", "or"),
    (r"قريب|قريبا|بعدين|في اقرب وقت|وقت ما|لما نقدر", "later"),
]
_MONTHS_AR = {
    "يناير": 1, "فبراير": 2, "مارس": 3, "ابريل": 4, "مايو": 5, "يونيو": 6, "يونيه": 6, "يوليو": 7,
    "يوليه": 7, "اغسطس": 8, "سبتمبر": 9, "اكتوبر": 10, "نوفمبر": 11, "ديسمبر": 12,
}  # fmt: skip
_ENGLISH = [
    (r"tmrw", "tomorrow"),
    (r"tonight|right now|now|this (?:morning|afternoon|evening)", "today"),
    (r"end of (?:the |this )?day|eod|cob|close of business", "end of day"),
    (r"last day of", "end of"),
    (r"half an hour|a quarter of an hour", "minutes"),
    (r"eow", "end of week"),
    (r"eom|month end", "end of month"),
    (r"(?:beginning|start) of", "start of"),
    (r"middle of|mid", "middle of"),
    (r"(?:a )?couple(?: of)?(?= \w+s(?!\w))", "2"),
    (r"(NUMBER_EN)", lambda m: str(_NUMBERS_EN[m[1]])),
    (r"((?:MONTH|the) )(ORDINAL_EN)(?= of| MONTH|$)", lambda m: f"{m[1]}{_ORDINALS_EN[m[2]]}th"),
    (r"(ORDINAL_EN)(?= of (?:MONTH|next|this))", lambda m: f"{_ORDINALS_EN[m[1]]}th"),
    (r"instead of|rather than", "not"),
    (r"(?:no|not) later than|(?:not|مش) after", "by"),
]

# "3 pm", "15:00" (written 15h00 first), "at 3", "الساعه 3", "الساعه خمسه ونص", "3 العصر". "يوم 3 العصر" is the 3rd.
_CLOCK = (
    r"(?<!\w)(?<!يوم )(?:(?:at |الساعه )?\d{1,2}(?:h\d{2}(?!\w)|(?:h\d{2})? ?(?:am|pm|a m|p m|o ?clock|noon|"
    r"الصبح|صباحا|الضهر|الظهر|ظهرا|العصر|عصرا|المغرب|بالليل|مساء|ليلا|ص|م)(?!\w))|"
    r"(?:at|الساعه) (?:\d{1,2}|NUMBER_AR)(?: ونص| وربع| وتلت| الا ربع| الا تلت)?(?!\w))"
)


def _fill(pattern: str) -> str:
    """Write the word lists into a pattern."""
    for name, words in (
        ("NUMBER_AR", _NUMBER_AR),
        ("NUMBER_EN", _any(_NUMBERS_EN)),
        ("ORDINAL_EN", _any(_ORDINALS_EN)),
        ("UNIT_AR", _UNIT_AR),
        ("MONTH", _MONTH),
        ("WEEKDAY", _WEEKDAY),
    ):
        pattern = pattern.replace(name, f"(?:{words})")
    return pattern


def _number(word: str) -> int:
    return int(word) if word.isdigit() else _NUMBERS_AR[word]


def _full_name(names: list[str]) -> Callable[[re.Match], str]:
    return lambda m: next(name for name in names if name.startswith(m[1][:3]))


def _compile(rules, prefix: str = "") -> list[tuple[re.Pattern, str | Callable]]:
    return [(re.compile(rf"(?<!\w){prefix}(?:{_fill(p)})(?!\w)"), new) for p, new in rules]


_TO_ENGLISH = [
    (re.compile(_fill(_CLOCK)), " "),
    *_compile([(rf"({_any(_MONTHS_AR)})", lambda m: _MONTHS[_MONTHS_AR[m[1]] - 1])], "[وفلب]?"),
    *_compile([(r"(jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)", _full_name(_MONTHS))]),
    *_compile([(r"(mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)", _full_name(_WEEKDAYS))]),
    *[(re.compile(rf"(?<!\w){_fill(p)}"), new) for p, new in _ATTACHED],
    # An attached conjunction or preposition still matches: "وبكره", "لبكره".
    *_compile(_ARABIC, "[وفلب]?"),
    *_compile(_ENGLISH),
]


def _to_english(text: str | None) -> str:
    marked = re.sub(r"(?<=\d):(?=\d\d)|(?<=\d)\.(?=\d\d\s*[ap]\.?m)", "h", (text or "").lower())
    marked = re.sub(r"(\d{1,2})\.(\d{1,2})\.(\d{4})", r"\1/\2/\3", marked)
    t = normalize(marked)
    for pattern, new in _TO_ENGLISH:
        t = re.sub(r"\s+", " ", pattern.sub(new, t)).strip()
    return t


# ---------- step 2: every day becomes its date, written <2026-12-17> ----------
IMPOSSIBLE = "?"  # written <?>: a day was named, but there is no such day, or it is before the meeting
CONFLICT = "!"  # written <!>: the weekday and the date are two different days

_DATE = r"<([\d-]+)>"
_UNIT = "day|night|week|month|hour"


def _next_weekday(day: date, name: str) -> date:
    return day + timedelta(days=(_WEEKDAYS.index(name) - day.weekday()) % 7 or 7)


def _exact(year: int, month: int, dom: int) -> date | None:
    """The date, or None when there is no such day or the year was misheard."""
    try:
        return date(year, month, dom) if 2000 <= year <= 2100 else None
    except ValueError:
        return None


def _month_day(day: date, dom: int, month: int, year: str | None = None) -> date | str:
    """ "20 December": this year, or the next one if it has passed. A year that is said is kept."""
    if year:
        return _exact(int(year) + (2000 if len(year) == 2 else 0), month, dom) or IMPOSSIBLE
    options = [_exact(day.year + ahead, month, dom) for ahead in range(5)]  # 29 February can be 4 years away
    return next((x for x in options if x and x >= day), IMPOSSIBLE)


def _add_months(day: date, months: int) -> date:
    year, month = divmod(day.year * 12 + day.month - 1 + months, 12)
    return date(year, month + 1, min(day.day, calendar.monthrange(year, month + 1)[1]))


def _day_of_month(day: date, dom: int) -> date | str:
    """ "The 20th": in this month, or in the next month that has such a day."""
    firsts = [_add_months(day.replace(day=1), ahead) for ahead in range(3)]
    options = [_exact(first.year, first.month, dom) for first in firsts]
    return next((x for x in options if x and x >= day), IMPOSSIBLE)


def _this_or_next_month(day: date, dom: int, which: str) -> date | str:
    first = _add_months(day.replace(day=1), 1 if which == "next" else 0)
    found = _exact(first.year, first.month, dom)
    return found if found and found >= day else IMPOSSIBLE


def _month_end(day: date) -> date:
    return _add_months(day.replace(day=1), 1) - timedelta(days=1)


def _named_month_end(day: date, month: int, year: str | None) -> date | str:
    first = _exact(int(year) if year else day.year + (month < day.month), month, 1)
    return _month_end(first) if first else IMPOSSIBLE


def _add(day: date, count: str | None, unit: str, sign: int = 1) -> date | None:
    """``day`` plus or minus "2 weeks", "a month", "48 hours". Hours count only as whole days."""
    n = int(count) if count and count.isdigit() else 1
    if n > 1000 or (unit == "hour" and n % 24):
        return None
    if unit == "month":
        return _add_months(day, sign * n)
    return day + sign * timedelta(days={"day": n, "night": n, "week": 7 * n, "hour": n // 24}[unit])


def _count_from(day: date, count: str, unit: str, direction: str, start: str) -> date | str | None:
    """ "2 days before <17 Dec>". A result before the meeting cannot be what was meant."""
    if count == "the" and unit != "day" and unit != "night":  # "the week before Sunday" is not one day
        return None
    found = _add(date.fromisoformat(start), count, unit, -1 if direction == "before" else 1)
    return IMPOSSIBLE if found and found < day else found


def _weekday_number(day: date, name: str, before: str | None, dom: str) -> date | str | None:
    """ "Thursday the 24th", "الخميس 24". "Thursday 5" may be 5 o'clock, so only the weekday counts."""
    if not before and int(dom) <= 12:
        return None
    return _agree(_day_of_month(day, int(dom)), name)


def _agree(found: date | str, name: str) -> date | str:
    """When the weekday is not the weekday of the date, one of them was misheard: the reviewer decides."""
    if found == IMPOSSIBLE:
        return IMPOSSIBLE
    return found if found.weekday() == _WEEKDAYS.index(name) else CONFLICT


def _this_week(day: date, name: str) -> date | str:
    sunday = _next_weekday(day, "sunday") - timedelta(days=7)
    found = sunday + timedelta(days=(_WEEKDAYS.index(name) + 1) % 7)
    return found if found >= day else IMPOSSIBLE


def _next_week(day: date, name: str) -> date:
    return _next_weekday(day, "sunday") + timedelta(days=(_WEEKDAYS.index(name) + 1) % 7)


def _in_range(dom: str, month: str) -> bool:
    return 1 <= int(dom) <= 31 and 1 <= int(month) <= 12


_TH = r"(?:st|nd|rd|th)"
_NOT_COUNTED = rf"(?! (?:{_UNIT})s?(?!\w))"  # "2-3 days" is not 2 March

# In order: what an earlier rule reads is a date for the later ones. A rule gets the meeting day and the
# matched words, and returns a date, IMPOSSIBLE, or None to leave the words as they are.
_DAY_RULES: list[tuple[str, Callable]] = [
    # Calendar dates
    (r"(\d{4})-(\d{1,2})-(\d{1,2})", lambda d, m: _exact(int(m[1]), int(m[2]), int(m[3])) or IMPOSSIBLE),
    (
        rf"(?:day )?(\d{{1,2}})[/-](\d{{1,2}})(?:[/-](\d{{4}}|\d{{2}}))?{_NOT_COUNTED}",
        lambda d, m: _month_day(d, int(m[1]), int(m[2]), m[3]) if _in_range(m[1], m[2]) else None,
    ),
    (
        rf"(?:day |the )?(\d{{1,2}}){_TH}? (?:of )?(MONTH)(?: (\d{{4}}))?",
        lambda d, m: _month_day(d, int(m[1]), _MONTHS.index(m[2]) + 1, m[3]),
    ),
    (
        rf"(MONTH) (?:the )?(\d{{1,2}}){_TH}?(?: (\d{{4}}))?",
        lambda d, m: _month_day(d, int(m[2]), _MONTHS.index(m[1]) + 1, m[3]),
    ),
    (
        rf"(?:day |the )?(\d{{1,2}}){_TH}? (?:(?:of|in|في) )?(next|this) month",
        lambda d, m: _this_or_next_month(d, int(m[1]), m[2]),
    ),
    (rf"(WEEKDAY) (day |the )?(\d{{1,2}}){_TH}?{_NOT_COUNTED}", lambda d, m: _weekday_number(d, m[1], m[2], m[3])),
    (rf"day (\d{{1,2}})|(?:the )?(\d{{1,2}}){_TH}", lambda d, m: _day_of_month(d, int(m[1] or m[2]))),
    (r"(?:the|on) (\d{1,2})$", lambda d, m: _day_of_month(d, int(m[1]))),
    # "By 20" is a day, "by 3" may be a clock time
    (r"(?:(?<=by )|(?<=before )|(?<=to ))(1[3-9]|[23]\d)$", lambda d, m: _day_of_month(d, int(m[1]))),
    # Weeks, months and years
    (r"(WEEKDAY) (?:\w+ )?next week", lambda d, m: _next_week(d, m[1])),
    (r"next week (?:on )?(?:day )?(WEEKDAY)", lambda d, m: _next_week(d, m[1])),
    (r"(WEEKDAY) (?:of )?this week", lambda d, m: _this_week(d, m[1])),
    (r"end of next week", lambda d, m: _next_week(d, "thursday")),
    (
        r"end of (?:the |this )?week|(?<!early )(?<!later )this week",
        lambda d, m: d if d.weekday() == 3 else _next_weekday(d, "thursday"),
    ),
    (r"start of (?:the |next )?week", lambda d, m: _next_weekday(d, "sunday")),
    (r"end of next month", lambda d, m: _month_end(_add_months(d, 1))),
    (r"end of (?:the |this )?month|this month", lambda d, m: _month_end(d)),
    (r"start of (?:the |next )?month", lambda d, m: _add_months(d.replace(day=1), 1)),
    (r"end of (MONTH)(?: (\d{4}))?", lambda d, m: _named_month_end(d, _MONTHS.index(m[1]) + 1, m[2])),
    (r"start of (MONTH)(?: (\d{4}))?", lambda d, m: _month_day(d, 1, _MONTHS.index(m[1]) + 1, m[2])),
    (r"end of (?:the |this )?year", lambda d, m: date(d.year, 12, 31)),
    (r"end of (20\d\d)", lambda d, m: date(int(m[1]), 12, 31)),
    (r"end of next year", lambda d, m: date(d.year + 1, 12, 31)),
    (r"start of (?:the |next )?year", lambda d, m: date(d.year + 1, 1, 1)),
    # Counts from the meeting day
    (r"(?:the )?day after tomorrow", lambda d, m: d + timedelta(days=2)),
    (r"tomorrow", lambda d, m: d + timedelta(days=1)),
    (r"today", lambda d, m: d),
    (r"(?:in|within|over) the next (week|month)", lambda d, m: _add(d, None, m[1])),
    (r"(?:in|within|after) (?:\d+ |an? |few )*minutes?", lambda d, m: d),
    (
        rf"(?:in|within|after|over) (?:(?:(?:the )?next )?(\d+)|a|an|one) ({_UNIT})s?(?! from)",
        lambda d, m: _add(d, m[1], m[2]),
    ),
    (r"(?:in|after) day(?! (?:WEEKDAY|before|after|<))", lambda d, m: d + timedelta(days=1)),
    (r"^(\d+) (day|week|month)s?$", lambda d, m: _add(d, m[1], m[2])),
    # Weekdays. Next to a date, the two must agree.
    (rf"(WEEKDAY)(?: (?:the|on|day|الموافق))* {_DATE}", lambda d, m: _agree(date.fromisoformat(m[2]), m[1])),
    (rf"(?<!not ){_DATE}(?: (?:on|day))* (WEEKDAY)", lambda d, m: _agree(date.fromisoformat(m[1]), m[2])),
    (r"(?:from )?(?:day )?(WEEKDAY) to (?:day )?(WEEKDAY)", lambda d, m: _next_weekday(_next_weekday(d, m[1]), m[2])),
    (r"(?:day )?(WEEKDAY) after next", lambda d, m: _next_weekday(d, m[1]) + timedelta(days=7)),
    (r"(?:(?:next|this|day) )*(WEEKDAY)(?: next| this)?", lambda d, m: _next_weekday(d, m[1])),
    # Counts from another day
    (
        rf"(the|a|an|one|\d+) ({_UNIT})s? (before|after) (?:the |on )?{_DATE}",
        lambda d, m: _count_from(d, m[1], m[2], m[3], m[4]),
    ),
    (
        rf"(?:(?:in|within|after) )?(a|an|one|\d+) ({_UNIT})s? from (?:the |on )?{_DATE}",
        lambda d, m: _count_from(d, m[1], m[2], "after", m[3]),
    ),
    (rf"(before|after) {_DATE} by (\d+) ({_UNIT})s?", lambda d, m: _count_from(d, m[3], m[4], m[1], m[2])),
    (rf"(?:from )?{_DATE} to {_DATE}", lambda d, m: date.fromisoformat(m[2]) if m[1] <= m[2] else IMPOSSIBLE),
]
_DAY_PATTERNS = [(re.compile(rf"(?<![\w<-])(?:{_fill(p)})(?![\w-])"), rule) for p, rule in _DAY_RULES]


def _find_days(t: str, meeting_day: date) -> str:
    for pattern, rule in _DAY_PATTERNS:

        def replace(m: re.Match, rule=rule) -> str:
            found = rule(meeting_day, m)
            return m[0] if found is None else f"<{found}>"

        t = pattern.sub(replace, t)
    return t


# ---------- step 3: one day is the deadline ----------
# The day that is left is only a starting point, one of many ("every Thursday") or in the past.
_NOT_THE_DEADLINE = re.compile(
    rf"(?<!\w)(?:(?:after|from|since|starting) (?:the |on |day )?<|"
    r"(?:last|first|second|third|fourth) <|between(?!\w)|every (?:other )?(?:day|\d|week|month|<)|ago(?!\w)|"
    r"(?:not|cannot|t) (?:\w+ ){0,3}(?:before(?!\w)|(?:until|till|to) <)|(?:not|no) (?:earlier|sooner)|"
    rf"(?:{_UNIT})s? (?:before|after|from)(?!\w)|by \d+ (?:{_UNIT}))"
)
_VAGUE = re.compile(
    r"(?<!\w)(?:next week|next month|soon|later|asap|as soon as possible|sometime|at some point|eventually|after the|"
    r"middle of)(?!\w)"
)


def resolve_deadline(text: str | None, meeting_day: date) -> Resolution:
    """Resolve the spoken deadline words against the meeting's local date."""
    t = _find_days(_to_english(text), meeting_day)
    if _NOT_THE_DEADLINE.search(t):
        return Resolution(UNKNOWN, rule="relative to another day")
    t = re.sub(r"(?<!\w)not (?:on |by |day )?<[^>]*>", "", t)  # "Thursday, not Friday"
    days = set(re.findall(r"<([^>]*)>", t))
    if IMPOSSIBLE in days:
        return Resolution(UNKNOWN, rule="no such day")
    if CONFLICT in days:
        return Resolution(UNKNOWN, rule="weekday conflicts with date")
    if len(days) > 1 or (days and re.search(r"(?<!\w)or(?!\w)", t)):
        return Resolution(UNKNOWN, rule="more than one day")
    if days:
        return Resolution(DATE, date.fromisoformat(days.pop()))
    if re.search(r"(?<!\w)end of day(?!\w)", t):
        return Resolution(DATE, meeting_day)
    return Resolution(VAGUE, rule="vague") if _VAGUE.search(t) else Resolution(UNKNOWN)
