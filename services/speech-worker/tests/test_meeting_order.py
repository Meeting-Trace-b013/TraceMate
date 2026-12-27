"""A whole meeting offline: noisy microphones, the real detectors, the speech stage and the timeline (VAD-04).

Only the speech engine is scripted. It returns the words whose sound is in the audio it was sent, at the
times they have there, so a word the detector drops is missing here too. No model or network is used.
"""

import numpy as np
import pytest

from tests.helpers import FixedVad
from tests.test_timeline import manifest, session
from tracemate_speech.audio import SAMPLE_RATE
from tracemate_speech.engines.base import EngineResult, EngineSegment, Word
from tracemate_speech.stage import SpeechSettings, SpeechStage
from tracemate_speech.timeline import build_timeline, parse_manifest
from tracemate_speech.vad import EnergyVad

S = SAMPLE_RATE
WORD_S = 0.3


class Mic:
    """One participant's track: background sound per second, and sentences as (start, text, level)."""

    def __init__(self, background, *sentences, seconds=70, seed=1):
        rng = np.random.default_rng(seed)
        level = np.repeat(np.broadcast_to(background, seconds), S).astype(np.float64)
        self.words = []
        for start, text, loud in sentences:
            for i, word in enumerate(text.split()):
                at = start + i * WORD_S
                self.words.append((word, at))
                level[int(at * S) : int((at + WORD_S - 0.05) * S)] = loud  # a short dip between words
        self.audio = (rng.standard_normal(len(level)) * level).astype(np.float32)


class Hears:
    """An engine without segment times but with word times, like Cohere Transcribe 2."""

    name = provider = "cohere:test"
    timestamps = prompts = False
    words = True

    def __init__(self, mic):
        self.mic = mic

    def transcribe(self, clip, *, language, prompt, temperature=0.0):
        found = []
        for word, at in self.mic.words:
            middle = int((at + WORD_S / 2) * S)
            sound = self.mic.audio[middle : middle + 8]
            for i in np.flatnonzero(clip == sound[0]):
                if np.array_equal(clip[i : i + 8], sound):
                    start = i / S - WORD_S / 2
                    found.append(Word(word, max(start, 0.0), start + WORD_S - 0.05))
        text = " ".join(w.text for w in found)
        segments = (EngineSegment(0.0, len(clip) / S, text, words=tuple(found)),) if found else ()
        return EngineResult(segments, language, self.name)


def replay(vad, **mics):
    """(participant, text) of every line of the meeting, in order."""
    segments = {
        name: [
            s.to_dict()
            for s in SpeechStage([Hears(mic)], vad or EnergyVad()).run(mic.audio, SpeechSettings("ar")).segments
        ]
        for name, mic in mics.items()
    }
    sessions = parse_manifest(manifest(*(session(name, name) for name in mics)))
    return [(x.participant_id, x.text) for x in build_timeline(sessions, segments).lines]


def the_meeting():
    """Lines of the 2026-12-27 test meeting that came out in the wrong order, with invented times and sound:
    Malak muted at first with a noisy microphone, Yousef next to a fan that turns on, Khaled quiet."""
    return {
        "malak": Mic(
            [0.0] * 15 + [0.002] * 55,
            (20, "Wait, so the student pays twice?", 0.08),
            (36, "Good. I will write the payment test cases", 0.08),
        ),
        "khaled": Mic(
            0.0015,
            (15, "عندنا مشكلة في الـ payment", 0.03),
            (24, "بالظبط هصلح الـ backend خلال 3 أيام", 0.03),
            (60, "سلام", 0.006),
            seed=2,
        ),
        "yousef": Mic(
            [0.001] * 25 + [0.006] * 45,
            (5, "أنا خلصت الـ menu screen", 0.06),
            (30, "وأنا هقفل زرار الدفع في الـ app", 0.06),
            (62, "سلام", 0.06),
            seed=3,
        ),
    }


EXPECTED = [
    ("yousef", "أنا خلصت الـ menu screen"),
    ("khaled", "عندنا مشكلة في الـ payment"),
    ("malak", "Wait, so the student pays twice?"),
    ("khaled", "بالظبط هصلح الـ backend خلال 3 أيام"),
    ("yousef", "وأنا هقفل زرار الدفع في الـ app"),
    ("malak", "Good. I will write the payment test cases"),
    ("khaled", "سلام"),
    ("yousef", "سلام"),
]


def test_noisy_microphones_give_every_line_once_and_in_order():
    assert replay(None, **the_meeting()) == EXPECTED


def test_the_order_holds_when_the_detector_hears_speech_everywhere():
    """The failure of the real meeting: no silence is found, so only the gaps between words can split."""
    everything = [(i * 25 * S, min((i + 1) * 25, 70) * S) for i in range(3)]
    lines = replay(FixedVad(everything), **the_meeting())
    # Khaled's quiet goodbye is alone in 20 s of near silence, which the stage does not send (ADR 032).
    assert lines == [x for x in EXPECTED if x != ("khaled", "سلام")]


@pytest.mark.parametrize("pause", [1.2, 2.0, 4.8])
def test_a_reply_in_a_pause_shows_between_the_two_halves(pause):
    """The reply is as short as the pause allows. Without the reply, the pause does not split the line."""
    first, second = (10, "one two", 0.1), (10.55 + pause, "three four", 0.1)
    whole = FixedVad([(8 * S, 20 * S)])
    asks, answers = Mic(0.002, first, second), Mic(0.002, (10.55 + pause / 2, "تمام", 0.1), seed=2)
    assert replay(whole, a=asks) == [("a", "one two three four")]
    assert replay(whole, a=asks, b=answers) == [("a", "one two"), ("b", "تمام"), ("a", "three four")]
