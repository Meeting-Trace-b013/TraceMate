import numpy as np
import pytest

from tests.helpers import synthetic_track
from tracemate_speech.audio import SAMPLE_RATE, AudioFormatError, decode_flac, encode_flac, load_audio_file, to_mono_16k
from tracemate_speech.vad import MAX_REGION_S, EnergyVad, make_vad


def test_flac_round_trip_keeps_samples():
    audio = synthetic_track([("speech", 1.0)])
    flac = encode_flac(audio)
    assert flac.startswith(b"fLaC")
    back = decode_flac(flac)
    assert len(back) == len(audio)
    assert np.max(np.abs(back - np.clip(audio, -1, 1))) < 1e-4


@pytest.mark.parametrize("data", [b"\x1aE\xdf\xa3webm", b"RIFF....WAVEfmt ", b""])
def test_decode_rejects_non_flac(data):
    with pytest.raises(AudioFormatError, match="not a FLAC"):
        decode_flac(data)


def test_decode_rejects_malformed_flac():
    with pytest.raises(AudioFormatError, match="malformed"):
        decode_flac(b"fLaC" + b"\x00" * 40)


def test_stereo_48k_becomes_mono_16k():
    stereo = np.stack([np.ones(48000), -np.ones(48000) * 0.5], axis=1)
    out = to_mono_16k(stereo, 48000)
    assert len(out) == SAMPLE_RATE and out.dtype == np.float32
    assert out[100] == pytest.approx(0.25)


def test_load_audio_file_reads_wav(tmp_path):
    import soundfile as sf

    path = tmp_path / "a.wav"
    sf.write(path, np.zeros(8000, dtype=np.float32), 8000)
    assert len(load_audio_file(path)) == SAMPLE_RATE


def test_energy_vad_finds_speech_and_skips_silence():
    audio = synthetic_track([("silence", 2), ("speech", 1.5), ("silence", 2), ("speech", 1), ("silence", 1)])
    regions = EnergyVad().regions(audio)
    assert len(regions) == 2
    (a1, b1), (a2, b2) = regions
    assert a1 / SAMPLE_RATE == pytest.approx(2 - 0.25, abs=0.06)
    assert b1 / SAMPLE_RATE == pytest.approx(3.5 + 0.25, abs=0.06)
    assert a2 / SAMPLE_RATE == pytest.approx(5.5 - 0.25, abs=0.06)


def test_energy_vad_merges_short_pauses_and_splits_long_speech():
    audio = synthetic_track([("speech", 1), ("silence", 0.3), ("speech", 1)])
    assert len(EnergyVad().regions(audio)) == 1
    long = synthetic_track([("silence", 1), ("speech", MAX_REGION_S * 2 + 3), ("silence", 1)])
    regions = EnergyVad().regions(long)
    assert len(regions) == 3
    assert all((b - a) / SAMPLE_RATE <= MAX_REGION_S for a, b in regions)


def test_energy_vad_silence_and_empty():
    assert EnergyVad().regions(synthetic_track([("silence", 3)])) == []
    assert EnergyVad().regions(np.zeros(0, dtype=np.float32)) == []


def test_make_vad_falls_back_without_silero(monkeypatch):
    import builtins

    real_import = builtins.__import__

    def fake_import(name, *args, **kwargs):
        if name.startswith("faster_whisper"):
            raise ImportError("not installed")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    assert make_vad("silero").name == "energy"


def test_silero_vad_on_silence():
    pytest.importorskip("faster_whisper")
    vad = make_vad("silero")
    assert vad.name == "silero"
    assert vad.regions(synthetic_track([("silence", 3)])) == []


def test_load_audio_file_reports_a_missing_file(tmp_path):
    with pytest.raises(FileNotFoundError, match="audio file not found"):
        load_audio_file(tmp_path / "missing.m4a")


def _write_m4a(path, seconds=2.0, rate=44100):
    """AAC in an MP4 container, stereo 44.1 kHz, like a phone or Teams recording."""
    av = pytest.importorskip("av")
    t = np.arange(int(seconds * rate)) / rate
    tone = (0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    with av.open(str(path), mode="w") as container:
        stream = container.add_stream("aac", rate=rate)
        stream.layout = "stereo"
        block = 1024
        for start in range(0, len(tone), block):
            chunk = tone[start : start + block]
            frame = av.AudioFrame.from_ndarray(np.stack([chunk, chunk]), format="fltp", layout="stereo")
            frame.sample_rate = rate
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode(None):
            container.mux(packet)


def test_load_audio_file_decodes_m4a_with_pyav(tmp_path):
    path = tmp_path / "meeting.m4a"
    _write_m4a(path)
    audio = load_audio_file(path)
    assert audio.dtype == np.float32
    assert abs(len(audio) / SAMPLE_RATE - 2.0) < 0.1
    assert 0.1 < float(np.sqrt(np.mean(audio**2))) < 0.4  # the tone survived decoding


def test_load_audio_file_rejects_garbage_with_a_clear_error(tmp_path):
    pytest.importorskip("av")
    path = tmp_path / "broken.m4a"
    path.write_bytes(b"not really audio")
    with pytest.raises(AudioFormatError, match="cannot decode broken.m4a"):
        load_audio_file(path)
