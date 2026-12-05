# Default and Strict mute policies

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

[Features, p. 4](../requirements/TraceMate-Features-2026-11-30.pdf#page=4) specifies both modes and automatic pause and resume.

## Problem

An app can be closed, unsupported, stale or present conflicting mute observations.

## Selected behavior

Known mute pauses both modes. Default lets capture continue when a conferencing check is unavailable and remaining checks pass. Strict pauses on unavailable detection. Both resume automatically once applicable checks clear, provided capture remains requested and consent, device and manual controls permit it. Preserve an interruption boundary and show its reason. Consent withdrawal, manual Pause and Stop, or session end cannot be cleared by an observation.

## Risks and open details

Default can capture speech unheard by the meeting when conferencing state is unavailable. Strict can omit intended speech. Explain both before consent. Define stale, conflicting, denied and forged-signal classifications and detailed mode switching before enabling supported adapters.
