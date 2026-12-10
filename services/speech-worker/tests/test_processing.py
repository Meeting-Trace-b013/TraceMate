import base64
import json

import numpy as np

from tracemate_speech.audio import SAMPLE_RATE, encode_flac
from tracemate_speech.processing import read_track


def test_frozen_chunk_keeps_session_offset_and_gap():
    flac = base64.b64encode(encode_flac(np.full(SAMPLE_RATE // 10, 0.5))).decode()
    lines = [
        json.dumps({"flac": flac, "offsetMs": 0}),
        json.dumps({"flac": flac, "offsetMs": 200}),
    ]
    result = read_track(lines, 300)
    assert len(result) == SAMPLE_RATE * 3 // 10
    assert np.all(result[:1600] == 0.5)
    assert not np.any(result[1600:3200])
    assert np.all(result[3200:] == 0.5)
