# ADR 010 · Audio synchronization across participants

**Status** Proposed

## Problem

Local wall clocks can disagree and drift. Arrival order changes with buffering and retries.

## Available options

Align by upload time, use estimated server time plus monotonic offsets, or correlate recordings acoustically.

## Recommended solution

Take timestamped server-time samples at start and repeatedly throughout capture. Interpolate offset across accepted samples. Use the midpoint estimate from the lowest round-trip sample and retain the uncertainty. Anchor the first sample to estimated server UTC. Add monotonic chunk offsets, then subtract the meeting’s actual start to compute meeting-relative segment time. Preserve gaps across pauses. Resample after sleep or a clock jump and open a new anchored session if the old mapping is unreliable.

## Trade-offs

The estimate needs no special hardware and cannot correct asymmetric latency perfectly. Acoustic correlation adds complexity and can fail with isolated headsets.

## Risks

Measure start and end cue skew, drift and the effect of network jitter on two laptops. Choose a tolerance from trials. Flag uncertain timing in review and keep input timing for diagnosis.
