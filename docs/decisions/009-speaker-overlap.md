# ADR 009 · Overlapping speech

**Status** Implemented in the speech worker for Tasks 3.13 and 3.14 on 2026-12-14. Not Verified: the thresholds come from the prototype and have not been measured with two laptops in one room (Task 3.18). Team approval was not recorded until the maintainer accepted it as implemented on 2026-12-23 (DOC-18); the thresholds still need measuring.

## Problem

Two participants may speak at once. A single ordered turn sequence can hide one utterance or attribute both to the same person.

## Available options

Mix all audio and diarize, retain independent tracks and overlapping intervals, or attempt automatic crosstalk suppression.

## Recommended solution

Transcribe tracks independently. Attach each segment to its recording participant and common timeline interval. Keep simultaneous segments and their individual evidence IDs. Identify the label as the source microphone. Allow reviewers to flag ambiguous speech without pretending to identify every voice in a shared room.

## Trade-offs

Track attribution is explainable and preserves overlap. A nearby speaker may be audible on more than one microphone.

## Risks

Features requires detection of duplicate cross-track pickup. Similar wording alone is insufficient evidence. Use measured timing and source evidence to suppress genuine echo, preserve independent overlap and retain provenance. Test with headsets and an intentional overlap, then separately test shared-room leakage and record attribution errors.

## Implementation (Tasks 3.13 and 3.14)

The speech worker's [timeline](../../services/speech-worker/src/tracemate_speech/timeline.py) keeps the recommended solution. Each track is transcribed alone, every line keeps its session and participant, and lines from all tracks are merged on server time ([ADR 010](010-clock-alignment.md)) and numbered once. The label is the recording microphone.

Duplicate pickup needs three kinds of evidence, as the risk above asks:

1. **Timing.** The lines overlap by at least half of the shorter one, after widening by both sessions' clock bounds plus 0.3 s.
2. **Wording.** At least 70% of the quieter line's words appear, in order, in the louder line, and the quieter line has at least three words. Containment rather than similarity, because a text-only engine gives one line for up to 30 s of speech, so the original can be part of a longer line.
3. **Source.** The quieter line's level on its own microphone is at most 0.6 of the louder one's.

Only then is the quieter line marked `echo` and left out of extraction. Matching wording and timing without the level difference gives `possible_echo`, which stays in for review. Simultaneous lines from two participants that are not echoes stay and are flagged `overlap`. A repeated line from the same participant within 10 s is marked `repeat`, and a line with more than six words a second is flagged `implausible_rate`. No line is deleted: flagged lines keep `duplicateOf` in the timeline. Comparing levels across two microphones assumes similar gain, which the two-laptop run must check.
