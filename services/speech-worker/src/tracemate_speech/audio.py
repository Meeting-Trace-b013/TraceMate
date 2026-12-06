"""Audio helpers: decode to 16 kHz mono float32, encode FLAC for engine requests."""

from __future__ import annotations

import io
from pathlib import Path

import numpy as np
import soundfile as sf

SAMPLE_RATE = 16000


class AudioFormatError(ValueError):
    """The bytes are not audio of the expected format."""


def to_mono_16k(data: np.ndarray, sample_rate: int) -> np.ndarray:
    """Average channels and resample linearly to 16 kHz float32."""
    x = np.asarray(data, dtype=np.float32)
    if x.ndim == 2:
        x = x.mean(axis=1)
    if sample_rate != SAMPLE_RATE and len(x):
        n = int(round(len(x) * SAMPLE_RATE / sample_rate))
        x = np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x)
    return np.ascontiguousarray(x, dtype=np.float32)


def decode_flac(data: bytes) -> np.ndarray:
    """Decode one FLAC chunk. Any other container (WebM, WAV, MP3...) is rejected:
    capture and transport are lossless FLAC (SYSTEM_ARCHITECTURE, capture and audio formats)."""
    if not data.startswith(b"fLaC"):
        raise AudioFormatError("not a FLAC stream")
    try:
        samples, rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    except (sf.LibsndfileError, RuntimeError) as e:
        raise AudioFormatError(f"malformed FLAC: {e}") from e
    return to_mono_16k(samples, rate)


def load_audio_file(path: str | Path) -> np.ndarray:
    """Decode a local recording for evaluation or manual runs.

    soundfile reads FLAC, WAV, OGG and MP3. Other formats (M4A, WebM...) are decoded with
    PyAV through faster-whisper when the local extra is installed."""
    try:
        samples, rate = sf.read(str(path), dtype="float32", always_2d=True)
        return to_mono_16k(samples, rate)
    except (sf.LibsndfileError, RuntimeError) as first_error:
        try:
            from faster_whisper import decode_audio
        except ImportError:
            raise AudioFormatError(
                f"cannot decode {Path(path).name}; convert it to FLAC or WAV, "
                'or install the local extra (pip install -e ".[local]")'
            ) from first_error
        return np.asarray(decode_audio(str(path), sampling_rate=SAMPLE_RATE), dtype=np.float32)


def encode_flac(samples: np.ndarray) -> bytes:
    """16-bit FLAC of 16 kHz mono samples (what engines receive)."""
    buf = io.BytesIO()
    sf.write(buf, np.clip(samples, -1.0, 1.0), SAMPLE_RATE, format="FLAC", subtype="PCM_16")
    return buf.getvalue()


def rms(samples: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(samples, dtype=np.float64)))) if len(samples) else 0.0
