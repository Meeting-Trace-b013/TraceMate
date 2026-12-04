# ADR 005 · Partial or missing uploads

**Status** Proposed

## Problem

A transport success on one laptop says nothing about the completeness of another track.

## Available options

Wait for all tracks, start automatically after a timeout, or allow an authorized operator to explicitly process partial inputs.

## Recommended solution

Each client finalizes a zero-based manifest with an expected count. Check every expected sequence and all eligible participants. An empty recording, unexpected interruption, missing chunk or unfinalized session is an omission. A deliberate pause preserves its timeline gap and permits complete processing. Default to waiting. If approved, a meeting manager may explicitly request partial processing with at least one eligible nonempty input. Freeze the included chunk IDs and omissions for that job and display the gaps in review and summary.

Ending a meeting, sealing each recording manifest and selecting partial inputs are separate operations. An ended meeting may still have uploads in flight. A sealed manifest lists the expected chunks even when some have yet to arrive. Eligibility also depends on consent and whether the selected encoded data can be decoded with the available container context. Preserve omissions in the job and published summary. [Recording lifecycle and audio formats](../architecture/SYSTEM_ARCHITECTURE.md#meeting-and-recording-lifecycle)

## Trade-offs

Waiting can delay the demo. A partial result is available sooner but missing speech can change its meaning. A person who declined is outside the expected recording set.

## Risks

Agree on upload cutoff, treatment of late chunks and who may authorize partial processing. Late data never changes published results silently. A replacement job and its publication rules require explicit handling.
