"""Speech-to-text evaluation: labelled-set format, normalization and WER/CER scoring (Task 2.16)."""

from .align import ErrorCounts, align_tokens, score_pair
from .dataset import Dataset, Recording, load_manifest
from .normalize import NORMALIZATION_VERSION, normalize, token_script, tokens

__all__ = [
    "NORMALIZATION_VERSION",
    "Dataset",
    "ErrorCounts",
    "Recording",
    "align_tokens",
    "load_manifest",
    "normalize",
    "score_pair",
    "token_script",
    "tokens",
]
