# ADR 009 · Overlapping speech

**Status** Proposed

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
