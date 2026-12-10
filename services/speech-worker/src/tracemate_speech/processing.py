"""Private API adapter for one frozen recording session.

Read JSON Lines from stdin. The first line contains the session's end offset in
milliseconds and the frozen speech settings. Subsequent lines contain verified
FLAC bytes in base64 and each chunk's offset from session start. Emit one JSON
array of SpeechStage segments. Checkpoint storage belongs to the coordinator.
"""

from __future__ import annotations

import base64
import json
import os
import sys
from collections.abc import Iterable

import numpy as np

from .audio import SAMPLE_RATE, decode_flac
from .config import build_detector, build_engines
from .language import needs_detection, normalize_mode
from .stage import SpeechSettings, SpeechStage
from .vad import make_vad

SAMPLES_PER_MS = SAMPLE_RATE // 1000


def read_track(lines: Iterable[str], end_offset_ms: int) -> np.ndarray:
    audio = np.zeros(end_offset_ms * SAMPLES_PER_MS, dtype=np.float32)
    for line in lines:
        chunk = json.loads(line)
        samples = decode_flac(base64.b64decode(chunk["flac"], validate=True))
        start = chunk["offsetMs"] * SAMPLES_PER_MS
        end = start + len(samples)
        if start < 0 or end > len(audio):
            raise ValueError("chunk outside the verified track timeline")
        audio[start:end] = samples
    return audio


def main() -> None:
    header = json.loads(sys.stdin.readline())
    mode = normalize_mode(header["speechLanguage"])
    audio = read_track(sys.stdin, header["endOffsetMs"])
    stage = SpeechStage(
        build_engines(),
        make_vad(os.environ.get("TM_VAD", "silero")),
        build_detector() if needs_detection(mode) else None,
    )
    result = stage.run(audio, SpeechSettings(language_mode=mode, vocabulary=", ".join(header["vocabulary"])))
    json.dump([segment.to_dict() for segment in result.segments], sys.stdout, ensure_ascii=True, allow_nan=False)


if __name__ == "__main__":
    main()
