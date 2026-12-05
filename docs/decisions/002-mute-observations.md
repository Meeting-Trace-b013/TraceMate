# ADR 002 · Mute detection and privacy

**Status** Proposed

## Problem

A conferencing mute button, the OS microphone permission and the app’s pause control describe different things. A user can mute a call while the device still delivers audio.

## Available options

Offer explicit TraceMate pause only, add supported platform adapters, or require a verified adapter for every session.

## Recommended solution

Give TraceMate its own visible recording control and persistent indicator. Describe which control governs this session before consent. On manual pause stop accepting frames, discard buffered frames that cross the pause boundary, and mark a gap. Device loss or permission loss interrupts capture. Validate each external observation source before exposing a follow-platform option.

The manual demo option requires explicit privacy approval. If strict conferencing mute following is confirmed as a requirement for a configuration, the manual option needs an approved scope of its own. Verify that configuration's signal and follow the uncertainty rule in [ADR 003](003-unknown-mute.md).

## Trade-offs

A manual control works across clients but asks users to manage two controls. An adapter can reduce that burden only where it can reliably report state.

## Risks

A stale observation could capture intended silence. Test exact Zoom, Teams and Meet client/OS combinations and obtain approval for notice text and pause behavior.
