"""Code checks on the model's proposals before human review (Task 2.22, FR-014, FR-029).

The model proposes; this code decides what is kept and flags what a reviewer must look at:

    evidence    cited line numbers must exist in this meeting's transcript. Lines that do not
                exist are dropped (evidence_lines_dropped). No valid line left: no_evidence and
                status "unclear", so invalid evidence never looks verified.
    owner       must be one of the meeting members (exact, spelling variants, or a unique first
                name). Anyone else is kept as ownerMention with owner_not_member. A task with no
                owner gets owner_missing.
    deadline    tasks only. Resolved in code from the spoken words (dates.py). Vague words give
                no date (deadline_vague), words the code cannot read give no date
                (deadline_unresolved), and words not found in the cited lines are flagged
                (deadline_not_in_evidence). A date before the meeting is flagged deadline_in_past.
    duplicates  same type, same owner and the same important words are merged with all their
                evidence. Another number, word or owner keeps both items.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date

from .dates import DATE, VAGUE, resolve_deadline
from .meeting import ITEM_TYPES, Meeting
from .text import normalize

SEVERITIES = ("low", "medium", "high")
PROGRESS_STATUSES = ("done", "in_progress", "blocked")
# Words that do not change which work a title names. Prepositions such as "from" stay important.
_FILLER_WORDS = frozenset({"a", "an", "the", "of", "please", "ال", "بتاع", "بتاعه"})

FLAGS = (
    "no_evidence",
    "evidence_lines_dropped",
    "owner_not_member",
    "owner_missing",
    "deadline_changed",
    "deadline_vague",
    "deadline_unresolved",
    "deadline_not_in_evidence",
    "deadline_in_past",
)


@dataclass
class Draft:
    """One item as the model proposed it, before any check."""

    type: str
    title: str
    owner: str | None = None
    owner_mention: str | None = None
    deadline_text: str | None = None
    severity: str | None = None
    evidence: list[int] = field(default_factory=list)
    confidence: float | None = None
    progress_status: str | None = None
    raw: list[dict] = field(default_factory=list)
    deadline_changed: bool = False  # two repeats of this item had different deadlines


@dataclass
class Item:
    """A checked proposal. Field names follow the Task 2.20 label format."""

    type: str
    title: str
    owner: str | None
    deadline: str | None
    evidence_lines: list[int]
    owner_mention: str | None = None
    deadline_text: str | None = None
    severity: str | None = None
    confidence: float | None = None
    progress_status: str | None = None
    flags: list[str] = field(default_factory=list)
    ai_original: list[dict] = field(default_factory=list)

    @property
    def status(self) -> str:
        # Proposed items still need human review (ADR 006); unclear ones have no valid evidence.
        return "unclear" if "no_evidence" in self.flags else "proposed"

    def to_dict(self) -> dict:
        return {
            "type": self.type,
            "title": self.title,
            "owner": self.owner,
            "deadline": self.deadline,
            "evidenceLines": self.evidence_lines,
            "ownerMention": self.owner_mention,
            "deadlineText": self.deadline_text,
            "severity": self.severity,
            "confidence": self.confidence,
            "progressStatus": self.progress_status,
            "status": self.status,
            "flags": self.flags,
            "aiOriginal": self.ai_original,
        }


# ---------- parsing the model's JSON ----------
def _evidence(value) -> list[int]:
    if not isinstance(value, list):
        value = [value] if value not in (None, "") else []
    numbers: list[int] = []
    for v in value:
        if isinstance(v, bool):
            continue
        if isinstance(v, int):
            numbers.append(v)
            continue
        digits = "".join(ch for ch in str(v) if ch.isdigit())  # "L12", "line 12", "12"
        if digits:
            numbers.append(int(digits))
    return numbers


def _text(value) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text if text and text.lower() not in ("null", "none", "n/a", "-") else None


def drafts_from(data: dict) -> list[Draft]:
    """Read {"items": [...]} from the model. Unknown types and items without a title are dropped."""
    drafts = []
    for x in data.get("items") or []:
        if not isinstance(x, dict):
            continue
        kind = str(x.get("type") or "").strip().lower()
        title = _text(x.get("title"))
        if kind not in ITEM_TYPES or not title:
            continue
        conf = x.get("confidence")
        severity = (_text(x.get("severity")) or "").lower()
        progress = (_text(x.get("progress_status")) or "").lower().replace(" ", "_").replace("-", "_")
        drafts.append(
            Draft(
                type=kind,
                title=title[:300],
                owner=_text(x.get("owner")),
                owner_mention=_text(x.get("owner_mention")),
                deadline_text=_text(x.get("deadline_text")),
                severity=severity if severity in SEVERITIES else None,
                evidence=_evidence(x.get("evidence")),
                confidence=max(0.0, min(1.0, float(conf))) if isinstance(conf, int | float) else None,
                progress_status=progress if kind == "progress" and progress in PROGRESS_STATUSES else None,
                raw=[x],
            )
        )
    return drafts


# ---------- owners ----------
def match_member(name: str | None, members: list[str]) -> str | None:
    """The member a name refers to, or None. Accepts spelling variants and a unique first name."""
    wanted = normalize(name)
    if not wanted:
        return None
    by_norm = {normalize(m): m for m in members}
    if wanted in by_norm:
        return by_norm[wanted]
    first = wanted.split()[0]
    candidates = [m for n, m in by_norm.items() if n.split() and (n.split()[0] == first or n == first)]
    return candidates[0] if len(candidates) == 1 else None


# ---------- duplicates ----------
def _title_words(title: str) -> list[str]:
    """The words that say what the work is, in order: no filler words, Arabic "ال" or English plural "s"."""
    words = []
    for word in re.split(r"[\s/-]+", normalize(title)):
        if not word or word in _FILLER_WORDS:
            continue
        word = re.sub(r"^و?ال(?=\w{3})", "", word)
        if re.fullmatch(r"[a-z]{3,}s", word) and not word.endswith("ss"):
            word = word[:-1]
        words.append(word)
    return words


def _same_title(a: str, b: str) -> bool:
    """True only when every important word and number is the same. When unsure, both items stay."""
    return normalize(a) == normalize(b) or _title_words(a) == _title_words(b) != []


def _said_at(draft: Draft, meeting: Meeting) -> tuple[int, int]:
    """Where the deadline was said: the last cited line with its words, and the place in that line.
    When no cited line has the words, the last cited line."""
    words = normalize(draft.deadline_text)
    cited = [(x.line, normalize(x.text).rfind(words)) for x in meeting.lines if x.line in draft.evidence]
    return max([x for x in cited if x[1] >= 0] or cited, default=(0, -1))


def _merge_deadline(twin: Draft, d: Draft, meeting: Meeting) -> None:
    """Keep the deadline that was said last. A different day is a change, so the reviewer is told."""
    if not d.deadline_text:
        return
    if not twin.deadline_text:
        twin.deadline_text = d.deadline_text
        return
    day = resolve_deadline(twin.deadline_text, meeting.meeting_date).date
    other_day = resolve_deadline(d.deadline_text, meeting.meeting_date).date
    same = day == other_day if day else normalize(twin.deadline_text) == normalize(d.deadline_text)
    twin.deadline_changed = twin.deadline_changed or not same
    if _said_at(d, meeting) > _said_at(twin, meeting):
        twin.deadline_text = d.deadline_text


def _merge_progress(twin: Draft, d: Draft) -> None:
    """Keep the progress status that was reported last: "started" and later "finished" is done."""
    if d.progress_status and (not twin.progress_status or max(d.evidence, default=0) > max(twin.evidence, default=0)):
        twin.progress_status = d.progress_status


def merge_duplicates(drafts: list[Draft], meeting: Meeting) -> list[Draft]:
    """Merge repeats of the same item (for example across transcript parts). Only the same type
    and the same owner can merge: the same work for two people stays two tasks."""
    merged: list[Draft] = []
    for d in drafts:
        owner = normalize(d.owner or d.owner_mention)
        twin = next(
            (
                m
                for m in merged
                if m.type == d.type and normalize(m.owner or m.owner_mention) == owner and _same_title(m.title, d.title)
            ),
            None,
        )
        if twin is None:
            merged.append(d)
            continue
        # Both before the evidence is joined: it says which one came last.
        _merge_deadline(twin, d, meeting)
        _merge_progress(twin, d)
        twin.evidence = list(dict.fromkeys(twin.evidence + d.evidence))
        twin.severity = twin.severity or d.severity
        twin.confidence = max((c for c in (twin.confidence, d.confidence) if c is not None), default=None)
        twin.raw += d.raw
    return merged


# ---------- checks ----------
def check(draft: Draft, meeting: Meeting) -> Item:
    flags: list[str] = []

    valid = meeting.line_numbers
    evidence = sorted({n for n in draft.evidence if n in valid})
    if len(evidence) < len(set(draft.evidence)):
        flags.append("evidence_lines_dropped")
    if not evidence:
        flags.append("no_evidence")

    owner = match_member(draft.owner, meeting.members)
    mention = draft.owner_mention
    if draft.owner and owner is None:
        mention = mention or draft.owner
    if owner is None and mention:
        owner = match_member(mention, meeting.members)
        if owner is None:
            flags.append("owner_not_member")
        else:
            mention = None
    if draft.type in ("decision", "agreement", "question", "problem"):
        owner, mention = None, None  # group items have no owner in the label format
        flags = [f for f in flags if f != "owner_not_member"]
    if draft.type == "task" and owner is None and not mention:
        flags.append("owner_missing")

    deadline: date | None = None
    deadline_text = draft.deadline_text if draft.type == "task" else None
    if deadline_text:
        if draft.deadline_changed:
            flags.append("deadline_changed")
        resolution = resolve_deadline(deadline_text, meeting.meeting_date)
        if resolution.kind == DATE:
            deadline = resolution.date
        elif resolution.kind == VAGUE:
            flags.append("deadline_vague")
        else:
            flags.append("deadline_unresolved")
        if evidence and normalize(deadline_text) not in normalize(meeting.text_of(evidence)):
            flags.append("deadline_not_in_evidence")
        if deadline and deadline < meeting.meeting_date:
            flags.append("deadline_in_past")

    return Item(
        type=draft.type,
        title=draft.title,
        owner=owner,
        deadline=deadline.isoformat() if deadline else None,
        evidence_lines=evidence,
        owner_mention=mention,
        deadline_text=deadline_text,
        severity=draft.severity if draft.type == "problem" else None,
        confidence=draft.confidence,
        progress_status=draft.progress_status if draft.type == "progress" else None,
        flags=flags,
        ai_original=draft.raw,
    )


def check_all(drafts: list[Draft], meeting: Meeting) -> list[Item]:
    return [check(d, meeting) for d in merge_duplicates(drafts, meeting)]


# ---------- expected items (label files) ----------
def check_labels(items: list[dict], meeting: Meeting) -> list[str]:
    """Problems in a hand-written label file, using the same rules as the model's items."""
    problems = []
    valid = meeting.line_numbers
    for i, item in enumerate(items, 1):
        where = f"{meeting.id} item {i}"
        if item.get("type") not in ITEM_TYPES:
            problems.append(f"{where}: unknown type {item.get('type')!r}")
        if not _text(item.get("title")):
            problems.append(f"{where}: missing title")
        lines = item.get("evidenceLines")
        if not isinstance(lines, list) or not lines:
            problems.append(f"{where}: needs at least one evidence line")
        else:
            missing = [n for n in lines if n not in valid]
            if missing:
                problems.append(f"{where}: evidence lines {missing} are not in the transcript")
        owner = item.get("owner")
        if owner is not None and owner not in meeting.members:
            problems.append(f"{where}: owner {owner!r} is not a meeting member")
        deadline = item.get("deadline")
        if deadline is not None:
            try:
                if date.fromisoformat(deadline) < meeting.meeting_date:
                    problems.append(f"{where}: deadline {deadline} is before the meeting")
            except (TypeError, ValueError):
                problems.append(f"{where}: deadline {deadline!r} is not an ISO date")
    return problems
