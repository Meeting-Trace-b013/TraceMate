# ADR 003 · Unknown mute states

**Status** Proposed

## Problem

External mute information can be absent, stale or contradictory while the microphone remains accessible.

## Available options

Suspend on uncertainty, continue with a warning, or allow only independent manual recording on unsupported configurations.

## Recommended solution

In any mode advertised as following a platform mute, treat stale, conflicting and unavailable observations as unknown. Suspend capture, record a gap, and require a confirmed state and deliberate resume. Offer independent manual mode only through an explicit choice with a persistent notice and separately approved privacy behavior. Decline or withdrawal always takes precedence.

## Trade-offs

Conservative suspension can lose speech. Independent manual mode requires the participant to understand the separate recording control.

## Risks

Platform updates can invalidate observations. Define and test freshness thresholds for each adapter. Leave unsupported combinations disabled for follow-platform mode.
