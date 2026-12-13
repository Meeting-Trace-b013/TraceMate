# ADR 033 · Transcript cleanup with a project glossary

**Status** Proposed on 2026-12-13. Team approval is not recorded. It adds an optional step between the speech stage ([ADR 013](013-speech-stage.md)) and extraction ([ADR 020](020-extraction-stage.md)). It follows the architecture rule to keep transcript corrections separate from the original speech result ([system architecture](../architecture/SYSTEM_ARCHITECTURE.md#processing-and-evidence)). [FR-018](../requirements/SRS.md#fr-018) and the provider consent rule ([ADR 030, D7](030-processing-jobs.md#provider-consent-d7)) apply.

## Context

On the read recording measured for [ADR 031](031-speech-language-approach.md), the speech engines often wrote English technical terms in Arabic letters (`ستيدجينج سيرفر`) or as similar-sounding English words (`Aero Handling` for error handling). Wrong terms make extracted titles and summaries harder to read and to match against board tasks. Prompting the speech engine with a vocabulary helps Whisper only partly, and Cohere's Arabic model takes no prompt ([ADR 032](032-cohere-speech-engine.md)).

## Decision

1. Add `tm-extract cleanup` and `cleanup.clean_transcript()` in the extraction worker. The step reuses the extraction model chain, fallbacks and key handling, so it adds no provider.
2. The model receives numbered lines with speakers and the project glossary, and returns `{"lines": [{"line", "text"}]}`. The prompt (`tm-cleanup-1`) allows only respelling misheard words. It forbids adding, removing, reordering, translating or summarizing anything, and converting Egyptian Arabic to Modern Standard Arabic.
3. Code checks every returned line and keeps the original text when the line is empty, its word count changes by more than 30% or more than two words, whichever is larger, a new Arabic word appears (a prefix split off an existing word, such as `ال`, is allowed), or a new English word appears that is neither in the line nor in the glossary. A skipped line and a model failure also keep the original text.
4. Every line keeps its original text, its speaker and any times, and records `changed` and the reason for any refusal. The speech result itself is never overwritten.
5. The glossary is the project vocabulary list of FR-018. Until the worker reads project settings, it is given on the command line or in a file.

## Evidence

The [cleanup tests](../../services/extraction-worker/tests/test_cleanup.py) use scripted model replies, with no key or network, for a kept fix with its original text and times, each refusal reason, a skipped line, a model failure, parts of a long transcript and the command line. One run on the Cohere transcript of the ADR 031 recording (one speaker reading a script, scored with `tm-norm-1` against the script text) lowered WER from 33.2% to 31.3% and English-word WER from 27.7% to 23.2%, with Arabic-word WER unchanged. The recording, transcripts and glossary stay outside Git.

## Consequences

The checks prefer missing a fix to accepting an invented word, so a term the glossary does not contain is not corrected. Writing full terms such as `seat selection screen` matters. Transcript text goes to the same providers as extraction, so the consent decision for extraction covers this step too. One read recording is not verification: the effect on real meetings and on extraction and summary quality is not measured. Running the step in processing jobs belongs to pipeline integration (Task 3.11). A person's correction of a line belongs to the transcript screen (Task 4.18) and must also keep the original.

[Extraction worker](../../services/extraction-worker/README.md#clean-a-transcript)
