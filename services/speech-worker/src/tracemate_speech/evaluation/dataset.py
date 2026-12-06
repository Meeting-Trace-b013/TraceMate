"""Labelled speech evaluation set: manifest format, loading and validation.

A dataset is a folder kept OUTSIDE Git (recordings and transcripts are sensitive):

    my-eval-set/
      manifest.json
      audio/rec-001.flac            consented recording
      references/rec-001.txt        what was really said, written by hand (LABELLING.md)

manifest.json:

    {
      "dataset": "tm-speech-2026-12",
      "recordings": [
        {
          "id": "rec-001",
          "audio": "audio/rec-001.flac",
          "reference": "references/rec-001.txt",
          "language": "mixed",
          "speakers": 2,
          "duration_s": 312,
          "consent": "All speakers consented on 2026-12-03 for evaluation use",
          "notes": "laptop mic, quiet room"
        }
      ]
    }

Paths are relative to the manifest. language is "ar", "en" or "mixed".
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

from .normalize import tokens

LANGUAGES = ("ar", "en", "mixed")
AUDIO_EXTENSIONS = (".flac", ".wav", ".mp3", ".m4a", ".ogg", ".opus", ".webm")
_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


class DatasetError(ValueError):
    """The manifest is unreadable or structurally invalid."""


@dataclass(frozen=True)
class Recording:
    id: str
    language: str
    audio: Path | None
    reference: Path
    speakers: int | None = None
    duration_s: float | None = None
    consent: str = ""
    notes: str = ""

    def reference_text(self) -> str:
        return read_text(self.reference)


@dataclass(frozen=True)
class Dataset:
    name: str
    root: Path
    recordings: tuple[Recording, ...]


def read_text(path: Path) -> str:
    # utf-8-sig accepts files saved by Windows Notepad with a byte-order mark.
    return path.read_text(encoding="utf-8-sig")


def load_manifest(path: str | Path) -> Dataset:
    """Load a manifest. Raises DatasetError for structural problems only;
    use validate() for missing files and labelling problems."""
    manifest = Path(path)
    try:
        data = json.loads(read_text(manifest))
    except FileNotFoundError as e:
        raise DatasetError(f"manifest not found: {manifest}") from e
    except json.JSONDecodeError as e:
        raise DatasetError(f"manifest is not valid JSON: {e}") from e
    if not isinstance(data, dict) or not isinstance(data.get("recordings"), list):
        raise DatasetError('manifest must be an object with a "recordings" list')
    root = manifest.resolve().parent
    recordings = []
    for index, item in enumerate(data["recordings"]):
        where = f"recordings[{index}]"
        if not isinstance(item, dict):
            raise DatasetError(f"{where} must be an object")
        for key in ("id", "reference", "language"):
            if not isinstance(item.get(key), str) or not item[key].strip():
                raise DatasetError(f'{where} needs a non-empty "{key}"')
        audio = item.get("audio")
        recordings.append(
            Recording(
                id=item["id"].strip(),
                language=item["language"].strip().lower(),
                audio=root / audio if isinstance(audio, str) and audio.strip() else None,
                reference=root / item["reference"],
                speakers=item.get("speakers") if isinstance(item.get("speakers"), int) else None,
                duration_s=item.get("duration_s") if isinstance(item.get("duration_s"), int | float) else None,
                consent=str(item.get("consent") or ""),
                notes=str(item.get("notes") or ""),
            )
        )
    return Dataset(name=str(data.get("dataset") or manifest.stem), root=root, recordings=tuple(recordings))


def validate(dataset: Dataset, require_audio: bool = True) -> tuple[list[str], list[str]]:
    """Return (errors, warnings). An evaluation must not run while errors remain."""
    errors: list[str] = []
    warnings: list[str] = []
    seen: set[str] = set()
    if not dataset.recordings:
        errors.append("the manifest has no recordings")
    for rec in dataset.recordings:
        label = f"{rec.id}:"
        if not _ID_RE.match(rec.id):
            errors.append(f"{label} id must be lowercase letters, digits, '-' or '_' (max 64)")
        if rec.id in seen:
            errors.append(f"{label} duplicate id")
        seen.add(rec.id)
        if rec.language not in LANGUAGES:
            errors.append(f"{label} language must be one of {', '.join(LANGUAGES)} (got '{rec.language}')")
        if not _inside(rec.reference, dataset.root):
            errors.append(f"{label} reference path leaves the dataset folder")
        elif not rec.reference.is_file():
            errors.append(f"{label} reference file not found: {rec.reference.name}")
        elif not tokens(rec.reference_text()):
            errors.append(f"{label} reference is empty after normalization")
        if rec.audio is None:
            (errors if require_audio else warnings).append(f"{label} no audio path")
        elif not _inside(rec.audio, dataset.root):
            errors.append(f"{label} audio path leaves the dataset folder")
        elif not rec.audio.is_file():
            (errors if require_audio else warnings).append(f"{label} audio file not found: {rec.audio.name}")
        if not rec.consent.strip():
            warnings.append(f"{label} no consent note recorded")
    present = {r.language for r in dataset.recordings}
    for language in LANGUAGES:
        if language not in present:
            warnings.append(f"no '{language}' recordings: results for that language will be missing")
    return errors, warnings


def init_manifest(audio_dir: str | Path, manifest_path: str | Path, dataset_name: str) -> int:
    """Create a manifest and empty reference files for every audio file in a folder.

    Existing reference files are never overwritten. Returns the number of recordings.
    """
    manifest = Path(manifest_path)
    if manifest.exists():
        raise DatasetError(f"{manifest} already exists; edit it instead")
    root = manifest.resolve().parent
    audio_root = Path(audio_dir).resolve()
    if not _inside(audio_root, root):
        raise DatasetError("put the audio folder inside the dataset folder, next to manifest.json")
    files = sorted(p for p in audio_root.rglob("*") if p.suffix.lower() in AUDIO_EXTENSIONS)
    if not files:
        raise DatasetError(f"no audio files ({', '.join(AUDIO_EXTENSIONS)}) in {audio_root}")
    (root / "references").mkdir(exist_ok=True)
    recordings = []
    used: set[str] = set()
    for audio in files:
        base = re.sub(r"[^a-z0-9_-]+", "-", audio.stem.lower()).strip("-")[:56] or "rec"
        rec_id, n = base, 2
        while rec_id in used:
            rec_id, n = f"{base}-{n}", n + 1
        used.add(rec_id)
        reference = root / "references" / f"{rec_id}.txt"
        if not reference.exists():
            reference.write_text("", encoding="utf-8")
        recordings.append(
            {
                "id": rec_id,
                "audio": audio.relative_to(root).as_posix(),
                "reference": reference.relative_to(root).as_posix(),
                "language": "TODO: ar | en | mixed",
                "speakers": None,
                "duration_s": None,
                "consent": "",
                "notes": "",
            }
        )
    manifest.write_text(
        json.dumps({"dataset": dataset_name, "recordings": recordings}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return len(recordings)


def _inside(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False
