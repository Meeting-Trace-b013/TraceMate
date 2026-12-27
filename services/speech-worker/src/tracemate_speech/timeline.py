"""One meeting timeline from every participant's track (Task 3.13) and cross-track guards (Task 3.14).

    per-session segments (track seconds) --chunk map--> media offsets --clock samples--> server time
        --merge--> one ordered, numbered timeline --guards--> flags and duplicates

Input is the worker API manifest (docs/api/WORKER_API.md) and, per session, the segments the speech
stage produced for that session's track. The track is the session's chunks joined in sequence order,
so a capture gap (pause or interruption) takes no track time; the chunk map puts it back.

Timing follows ADR 010: the offset between server time and media offset is interpolated linearly
between the session's clock samples, with the larger bound of the two. Outside the samples the
nearest one is used and its bound grows by 100 ppm of the distance. Every line keeps its session and
participant (ADR 009): the label is the recording microphone, not a voice identification.

Guards (FR-027, ADR 009). Nothing is deleted: a line that should not reach extraction gets
``duplicate_of`` and stays in the timeline with its flag, so a reviewer can see it.

- echo: one voice picked up by a second laptop. It needs all three: the times overlap (within the
  clock bounds), the quieter line's words are mostly found in order in the louder line, and the
  quieter line is clearly quieter on its own microphone. Wording and timing alone only give
  ``possible_echo``, which is shown to the reviewer and kept for extraction.
- repeat: the same participant's line repeated right after itself (engine loops across windows).
- implausible_rate: more words than anyone says in that time, often invented text. Flagged only.
- overlap: two participants speaking at once. Both lines are kept (genuine overlap is preserved).
"""

from __future__ import annotations

import bisect
import math
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from difflib import SequenceMatcher

from . import __version__
from .evaluation.normalize import tokens

DRIFT_PPM = 100.0  # ADR 010: bound growth outside the clock samples
ECHO_SLACK_MS = 300.0  # added to the two clock bounds when comparing times across laptops
ECHO_MIN_OVERLAP = 0.5  # share of the shorter line that must overlap
ECHO_MIN_CONTAINED = 0.7  # share of the quieter line's words found in order in the louder line
ECHO_MAX_LOUDNESS_RATIO = 0.6  # the echo is clearly quieter on its microphone than the original
ECHO_MIN_WORDS = 3  # "تمام" said by two people at once is genuine, not evidence of echo
POSSIBLE_ECHO_CONTAINED = 0.9
REPEAT_MAX_GAP_MS = 10_000.0
REPEAT_MIN_WORDS = 2
MAX_WORDS_PER_S = 6.0
RATE_MIN_WORDS = 8
# One person's lines are joined again when nobody else spoke in between, so a pause to think does not
# start a new line. Longer pauses and longer lines stay apart, so a line's time still says when it was said.
JOIN_MAX_PAUSE_MS = 5_000.0
JOIN_MAX_LINE_MS = 30_000.0
JOIN_MAX_BREAK_MS = 20.0  # more recording time than audio between two lines means a break in the recording


class TimelineError(ValueError):
    pass


# ---------------------------------------------------------------- manifest


def _epoch_ms(value: object, where: str) -> float:
    if not isinstance(value, str) or not value:
        raise TimelineError(f"{where} needs an ISO time")
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as e:
        raise TimelineError(f"{where} is not an ISO time") from e
    if moment.tzinfo is None:
        raise TimelineError(f"{where} needs a time zone")
    return moment.timestamp() * 1000.0


def _number(value: object, where: str, minimum: float | None = None) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise TimelineError(f"{where} needs a number")
    if minimum is not None and value < minimum:
        raise TimelineError(f"{where} must be at least {minimum:g}")
    return float(value)


def iso(epoch_ms: float) -> str:
    moment = datetime.fromtimestamp(round(epoch_ms) / 1000.0, tz=UTC)
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


@dataclass(frozen=True)
class ClockSample:
    offset_ms: float
    server_ms: float
    uncertainty_ms: float


@dataclass(frozen=True)
class Chunk:
    sequence: int
    start_offset_ms: float
    duration_ms: float


class SessionClock:
    """Media offset of one session -> estimated server time and its bound (ADR 010)."""

    def __init__(self, started_ms: float, uncertainty_ms: float, samples: Sequence[ClockSample] = ()) -> None:
        self.samples = sorted(samples, key=lambda s: s.offset_ms)
        if not self.samples:
            self.samples = [ClockSample(0.0, started_ms, uncertainty_ms)]
        self._offsets = [s.offset_ms for s in self.samples]

    def at(self, offset_ms: float) -> tuple[float, float]:
        samples = self.samples
        i = bisect.bisect_right(self._offsets, offset_ms)
        if i == 0 or i == len(samples):
            nearest = samples[0] if i == 0 else samples[-1]
            distance = abs(offset_ms - nearest.offset_ms)
            shift = nearest.server_ms - nearest.offset_ms
            return offset_ms + shift, nearest.uncertainty_ms + distance * DRIFT_PPM / 1e6
        a, b = samples[i - 1], samples[i]
        share = (offset_ms - a.offset_ms) / (b.offset_ms - a.offset_ms)
        shift_a, shift_b = a.server_ms - a.offset_ms, b.server_ms - b.offset_ms
        return offset_ms + shift_a + share * (shift_b - shift_a), max(a.uncertainty_ms, b.uncertainty_ms)


class TrackMap:
    """Seconds on a session's track (its chunks joined in sequence order) -> media offset in ms.
    Without chunks the track is taken to start at offset 0 with no gaps."""

    def __init__(self, chunks: Sequence[Chunk] = ()) -> None:
        self.chunks = sorted(chunks, key=lambda c: c.sequence)
        self._starts: list[float] = []
        position = 0.0
        for chunk in self.chunks:
            self._starts.append(position)
            position += chunk.duration_ms

    def offset_ms(self, track_s: float) -> float:
        t = track_s * 1000.0
        if not self.chunks:
            return t
        i = max(0, bisect.bisect_right(self._starts, t) - 1)
        chunk = self.chunks[i]
        return chunk.start_offset_ms + (t - self._starts[i])


@dataclass(frozen=True)
class Session:
    session_id: str
    participant_id: str
    clock: SessionClock
    track: TrackMap


def parse_manifest(data: Mapping) -> list[Session]:
    """Sessions of a worker API manifest, with their clocks and chunk maps. Raises TimelineError."""
    if not isinstance(data, Mapping) or not isinstance(data.get("sessions"), list):
        raise TimelineError("the manifest needs a 'sessions' list")
    chunks: dict[str, list[Chunk]] = {}
    for i, c in enumerate(data.get("chunks") or [], 1):
        where = f"chunk {i}"
        if not isinstance(c, Mapping) or not isinstance(c.get("sessionId"), str):
            raise TimelineError(f"{where} needs a sessionId")
        chunks.setdefault(c["sessionId"], []).append(
            Chunk(
                int(_number(c.get("sequence"), f"{where} sequence", 0)),
                _number(c.get("startOffsetMs"), f"{where} startOffsetMs", 0),
                _number(c.get("durationMs"), f"{where} durationMs", 0),
            )
        )
    sessions = []
    seen: set[str] = set()
    for i, s in enumerate(data["sessions"], 1):
        where = f"session {i}"
        if not isinstance(s, Mapping):
            raise TimelineError(f"{where} is not an object")
        session_id, participant_id = s.get("sessionId"), s.get("participantId")
        if (
            not isinstance(session_id, str)
            or not session_id
            or not isinstance(participant_id, str)
            or not participant_id
        ):
            raise TimelineError(f"{where} needs a sessionId and a participantId")
        if session_id in seen:
            raise TimelineError(f"{where} repeats a sessionId")
        seen.add(session_id)
        started = _epoch_ms(s.get("startedAt"), f"{where} startedAt")
        uncertainty = _number(s.get("clockUncertaintyMs", 0), f"{where} clockUncertaintyMs", 0)
        samples = []
        for j, cs in enumerate(s.get("clockSamples") or [], 1):
            w = f"{where} clock sample {j}"
            if not isinstance(cs, Mapping):
                raise TimelineError(f"{w} is not an object")
            samples.append(
                ClockSample(
                    _number(cs.get("offsetMs"), f"{w} offsetMs"),
                    _epoch_ms(cs.get("estimatedServerTime"), f"{w} estimatedServerTime"),
                    _number(cs.get("uncertaintyMs", 0), f"{w} uncertaintyMs", 0),
                )
            )
        offsets = [x.offset_ms for x in samples]
        if len(set(offsets)) != len(offsets):
            raise TimelineError(f"{where} has two clock samples at one offset")
        sessions.append(
            Session(
                session_id,
                participant_id,
                SessionClock(started, uncertainty, samples),
                TrackMap(chunks.get(session_id, [])),
            )
        )
    return sessions


# ---------------------------------------------------------------- timeline


@dataclass
class TimelineLine:
    session_id: str
    participant_id: str
    start_ms: float  # server time, epoch milliseconds
    end_ms: float
    uncertainty_ms: float
    text: str
    language: str | None = None
    confidence: float | None = None
    engine: str = ""
    rms: float | None = None
    media_start_ms: float = 0.0  # offset in the session's own audio (ADR 033: ties a line to its chunks)
    media_end_ms: float = 0.0
    track_start_ms: float = 0.0  # position in the joined audio, which leaves out breaks in the recording
    track_end_ms: float = 0.0
    line: int = 0
    flags: list[str] = field(default_factory=list)
    duplicate_of: int | None = None
    _tokens: list[str] = field(default_factory=list, repr=False)

    @property
    def kept(self) -> bool:
        return self.duplicate_of is None

    def flag(self, name: str) -> None:
        if name not in self.flags:
            self.flags.append(name)


@dataclass
class Timeline:
    origin_ms: float
    lines: list[TimelineLine]
    sessions: int
    missing_sessions: list[str] = field(default_factory=list)

    def counts(self) -> dict[str, int]:
        flags = Counter(f for line in self.lines for f in line.flags)
        return {"lines": len(self.lines), "kept": sum(x.kept for x in self.lines), **dict(sorted(flags.items()))}

    def to_dict(self) -> dict:
        """The full timeline with every line, flags and provenance. Contains transcript text: keep it outside Git."""
        return {
            "tool": f"tracemate-speech {__version__}",
            "timelineStart": iso(self.origin_ms),
            "sessions": self.sessions,
            "participants": len({x.participant_id for x in self.lines}),
            "missingSessions": self.missing_sessions,
            "counts": self.counts(),
            "lines": [
                {
                    "line": x.line,
                    "participantId": x.participant_id,
                    "sessionId": x.session_id,
                    "startMs": round(x.start_ms - self.origin_ms),
                    "endMs": round(x.end_ms - self.origin_ms),
                    "at": iso(x.start_ms),
                    "uncertaintyMs": round(x.uncertainty_ms),
                    "mediaStartMs": round(x.media_start_ms),
                    "mediaEndMs": round(x.media_end_ms),
                    "text": x.text,
                    "language": x.language,
                    "confidence": x.confidence,
                    "engine": x.engine,
                    "flags": x.flags,
                    "duplicateOf": x.duplicate_of,
                }
                for x in self.lines
            ],
        }

    def transcript(self) -> list[dict]:
        """Lines for the extraction stage ({line, speaker, text}): duplicates left out, numbers kept,
        so evidence line numbers point at the full timeline. The speaker is the participant ID."""
        return [{"line": x.line, "speaker": x.participant_id, "text": x.text} for x in self.lines if x.kept]


def _optional_float(value: object) -> float | None:
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else None


def build_timeline(sessions: Sequence[Session], segments: Mapping[str, Iterable[Mapping]]) -> Timeline:
    """Merge each session's segments (``start_s``/``end_s`` on its track, as written by the speech
    stage) into one numbered timeline and run the guards. Sessions without segments are listed in
    ``missing_sessions`` (no speech, a withdrawn participant, or a track not transcribed)."""
    lines: list[TimelineLine] = []
    missing = []
    for order, session in enumerate(sessions):
        found = segments.get(session.session_id)
        if found is None:
            missing.append(session.session_id)
            continue
        for k, seg in enumerate(found, 1):
            text = str(seg.get("text") or "").strip()
            if not text:
                continue
            start_s = _optional_float(seg.get("start_s"))
            end_s = _optional_float(seg.get("end_s"))
            if start_s is None or end_s is None or end_s < start_s or start_s < 0:
                raise TimelineError(f"session {order + 1} segment {k} needs start_s <= end_s")
            media_start, media_end = session.track.offset_ms(start_s), session.track.offset_ms(end_s)
            start, bound_a = session.clock.at(media_start)
            end, bound_b = session.clock.at(media_end)
            lines.append(
                TimelineLine(
                    session_id=session.session_id,
                    participant_id=session.participant_id,
                    start_ms=start,
                    end_ms=max(end, start),
                    uncertainty_ms=max(bound_a, bound_b),
                    text=text,
                    language=seg.get("language") if isinstance(seg.get("language"), str) else None,
                    confidence=_optional_float(seg.get("confidence")),
                    engine=str(seg.get("engine") or ""),
                    rms=_optional_float(seg.get("rms")),
                    media_start_ms=media_start,
                    media_end_ms=max(media_end, media_start),
                    track_start_ms=start_s * 1000.0,
                    track_end_ms=end_s * 1000.0,
                    _tokens=tokens(text),
                )
            )
    order_of = {s.session_id: i for i, s in enumerate(sessions)}
    lines.sort(key=lambda x: (x.start_ms, x.end_ms, order_of[x.session_id]))
    for n, line in enumerate(lines, 1):
        line.line = n
    origin = min((s.clock.at(s.track.offset_ms(0.0))[0] for s in sessions), default=0.0)
    if lines:
        origin = min(origin, lines[0].start_ms)
    apply_guards(lines)
    lines = join_lines(lines)
    return Timeline(origin, lines, len(sessions), missing)


# ---------------------------------------------------------------- joining


def _can_join(a: TimelineLine, b: TimelineLine, others_end_ms: float) -> bool:
    """b goes on from a: same recording, a short pause, and nobody else speaking during it."""
    if a.session_id != b.session_id or a.engine != b.engine:
        return False
    if not {*a.flags, *b.flags} <= {"overlap"}:  # keep a line the reviewer should check on its own
        return False
    recorded = b.media_start_ms - a.media_end_ms
    audio = b.track_start_ms - a.track_end_ms
    return (
        others_end_ms <= a.end_ms
        and b.start_ms - a.end_ms <= JOIN_MAX_PAUSE_MS
        and b.end_ms - a.start_ms <= JOIN_MAX_LINE_MS
        and recorded - audio <= JOIN_MAX_BREAK_MS
    )


def _joined(a: TimelineLine, b: TimelineLine) -> TimelineLine:
    known = [x.confidence for x in (a, b) if x.confidence is not None]
    return replace(
        a,
        end_ms=max(a.end_ms, b.end_ms),
        uncertainty_ms=max(a.uncertainty_ms, b.uncertainty_ms),
        text=f"{a.text} {b.text}",
        language=a.language if a.language == b.language else None,
        confidence=min(known, default=None),
        media_end_ms=max(a.media_end_ms, b.media_end_ms),
        track_end_ms=max(a.track_end_ms, b.track_end_ms),
        flags=list(dict.fromkeys([*a.flags, *b.flags])),
        _tokens=[*a._tokens, *b._tokens],
    )


def join_lines(lines: Sequence[TimelineLine]) -> list[TimelineLine]:
    """Join one person's neighbouring lines when nobody else spoke in between, and number the result.
    Runs after the guards: a duplicate is nobody speaking, and it follows the line it points at."""
    out: list[TimelineLine] = []
    number: dict[int, int] = {}  # line number before joining -> after
    last: int | None = None  # index in out of the last kept line
    ends: dict[str, float] = {}  # participant -> the latest end of their kept lines so far
    for line in lines:
        before = line.line
        if line.kept:
            others = max((end for who, end in ends.items() if who != line.participant_id), default=-math.inf)
            ends[line.participant_id] = max(ends.get(line.participant_id, -math.inf), line.end_ms)
            if last is not None and _can_join(out[last], line, others):
                out[last] = _joined(out[last], line)
                number[before] = last + 1
                continue
            last = len(out)
        out.append(line)
        number[before] = len(out)
    for n, line in enumerate(out, 1):
        line.line = n
        if line.duplicate_of is not None:
            line.duplicate_of = number[line.duplicate_of]
    return out


# ---------------------------------------------------------------- guards (Task 3.14)


def contained(part: Sequence[str], whole: Sequence[str]) -> float:
    """Share of ``part``'s words that appear, in order, in ``whole``."""
    if not part:
        return 0.0
    blocks = SequenceMatcher(None, list(part), list(whole), autojunk=False).get_matching_blocks()
    return sum(b.size for b in blocks) / len(part)


def _overlap_share(a: TimelineLine, b: TimelineLine, tolerance_ms: float) -> float:
    overlap = min(a.end_ms + tolerance_ms, b.end_ms) - max(a.start_ms - tolerance_ms, b.start_ms)
    shorter = min(a.end_ms - a.start_ms, b.end_ms - b.start_ms)
    if shorter <= 0:
        return 1.0 if overlap >= 0 else 0.0
    return max(0.0, min(1.0, overlap / shorter))


def _pairs(lines: Sequence[TimelineLine], reach_ms: float):
    """Pairs of lines from different participants whose times come within reach_ms of each other."""
    by_start = sorted(lines, key=lambda x: x.start_ms)
    longest = max((x.end_ms - x.start_ms for x in by_start), default=0.0)
    starts = [x.start_ms for x in by_start]
    for a in by_start:
        lo = bisect.bisect_left(starts, a.start_ms - longest - reach_ms)
        hi = bisect.bisect_right(starts, a.end_ms + reach_ms)
        for b in by_start[lo:hi]:
            if b is a or b.participant_id == a.participant_id or (b.start_ms, b.line) < (a.start_ms, a.line):
                continue
            if b.start_ms <= a.end_ms + reach_ms and a.start_ms <= b.end_ms + reach_ms:
                yield a, b


def apply_guards(lines: list[TimelineLine]) -> None:
    _mark_echoes(lines)
    _mark_repeats(lines)
    for line in lines:
        seconds = max((line.end_ms - line.start_ms) / 1000.0, 0.5)
        if len(line._tokens) >= RATE_MIN_WORDS and len(line._tokens) / seconds > MAX_WORDS_PER_S:
            line.flag("implausible_rate")
    for a, b in _pairs(lines, 0.0):
        if a.kept and b.kept and min(a.end_ms, b.end_ms) > max(a.start_ms, b.start_ms):
            a.flag("overlap")
            b.flag("overlap")


def _mark_echoes(lines: list[TimelineLine]) -> None:
    widest = max((x.uncertainty_ms for x in lines), default=0.0)
    candidates = []
    for a, b in _pairs(lines, 2 * widest + ECHO_SLACK_MS):
        tolerance = a.uncertainty_ms + b.uncertainty_ms + ECHO_SLACK_MS
        if _overlap_share(a, b, tolerance) < ECHO_MIN_OVERLAP:
            continue
        loud, quiet = (a, b) if (a.rms or 0.0) >= (b.rms or 0.0) else (b, a)
        if len(quiet._tokens) < ECHO_MIN_WORDS:
            continue
        share = contained(quiet._tokens, loud._tokens)
        if share < ECHO_MIN_CONTAINED:
            continue
        candidates.append((share, loud, quiet))
    # The strongest evidence first, so a line is the echo of its best match only once.
    for share, loud, quiet in sorted(candidates, key=lambda c: (-c[0], c[2].line)):
        if not quiet.kept or not loud.kept:
            continue
        quieter = (loud.rms or 0.0) > 0 and (quiet.rms or 0.0) / loud.rms <= ECHO_MAX_LOUDNESS_RATIO
        if quieter:
            quiet.duplicate_of = loud.line
            quiet.flag("echo")
        elif share >= POSSIBLE_ECHO_CONTAINED:
            quiet.flag("possible_echo")


def _mark_repeats(lines: list[TimelineLine]) -> None:
    last: dict[str, TimelineLine] = {}
    for line in lines:
        if not line.kept:
            continue
        before = last.get(line.participant_id)
        if (
            before is not None
            and len(line._tokens) >= REPEAT_MIN_WORDS
            and line._tokens == before._tokens
            and line.start_ms - before.end_ms <= REPEAT_MAX_GAP_MS
        ):
            line.duplicate_of = before.line
            line.flag("repeat")
            continue
        last[line.participant_id] = line
