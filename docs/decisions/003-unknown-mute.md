# Default and Strict mute policies

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

[Features, p. 4](../requirements/TraceMate-Features-2026-11-30.pdf#page=4) specifies both modes and automatic pause and resume.

## Problem

An app can be closed, unsupported, stale or present conflicting mute observations.

## Selected behavior

Known mute pauses both modes. Default lets capture continue when a conferencing check is unavailable and remaining checks pass. Strict pauses on unavailable detection. Both resume automatically once applicable checks clear, provided capture remains requested and consent, device and manual controls permit it. Preserve an interruption boundary and show its reason. Consent withdrawal, manual Pause and Stop, or session end cannot be cleared by an observation.

## Policy evaluation (Task 2.12)

A pure function in [policy.ts](../../apps/desktop/src/main/mute/policy.ts) decides from each check's latest observation, the mode, consent and the participant's manual control. Main computes the decision and the renderer receives it through a sender-validated preload method and event. The rules come from this ADR, the [SRS mute policies](../requirements/SRS.md#mute-policies) and Features p. 4:

| Input                                              | Default                  | Strict                      |
| -------------------------------------------------- | ------------------------ | --------------------------- |
| Consent pending, declined or withdrawn             | Idle, never records      | Idle, never records         |
| Stop                                               | Idle, final for session  | Idle, final for session     |
| Manual Pause                                       | Paused (`manual`)        | Paused (`manual`)           |
| Any check muted                                    | Paused (`mute_detected`) | Paused (`mute_detected`)    |
| A check unknown, all others pass                   | Records                  | Paused (`mute_unavailable`) |
| No desktop or browser meeting-app check registered | Records                  | Paused (`mute_unavailable`) |
| Every check unmuted                                | Records                  | Records                     |

The reported pause reason favors a manual Pause, then a detected mute, then unavailable detection. Resume clears only a manual Pause. It cannot override consent or a detected mute. Stop is final, and ending the session acts as Stop. Observations never change consent, Pause or Stop, so clearing a mute cannot restart recording the participant paused. The renderer can send Pause, Resume and Stop for the current session ID. Main sets consent and mode. Task 2.11 applies these decisions to the recorder and requires fresh authorization before issuing a resumed capture generation. [ADR 024](024-recording-lifecycle.md)

Task 2.12 settles these timing and initial-state details as implementation choices within the accepted rules:

- A check holds `unknown` until its first reading, so Strict starts paused until each check reports.
- A change that stops recording applies at once. A change that would resume recording from an observation waits 250 ms for the inputs to settle, and any blocking change in that window cancels it. This keeps resume under the Features target of about half a second and keeps recording paused while a control flaps. Participant intents and consent changes apply at once.
- A mode switch is evaluated at once.

**Proposed, needs team approval.** The documents leave these rules open. Task 2.12 implements the documented default for each and changes nothing else:

1. **Unknown non-conferencing checks in Default.** The SRS and Features cover an unavailable conferencing check. Task 2.12 applies the general rule (unknown continues in Default) to the system-microphone and digital-silence checks as well. The alternative is to pause on those checks in both modes.
2. **Stale observations.** The shared policy controller applies no maximum age. A detector that stops reporting keeps its last reading unless it reports that its source is unavailable. Platform-wide freshness rules still need team agreement.
3. **Conflicting observations.** Each check is evaluated separately, and any muted check pauses. Conflicts between two meeting-app checks are not classified further.
4. **Mode switching.** The evaluator accepts a mode change at any time. Who may switch modes during a session, and whether the change is journaled as a pause boundary, are open.

Task 2.13.1 uses a detector-local request deadline. A timed-out or lost Core Audio read is an unavailable source under the existing policy. The macOS check reports unknown in that case, and Strict still requires a passing conferencing check as well. [macOS detector](002-mute-observations.md#macos-core-audio-detector) Task 2.13.2 applies the same rule to Windows through the shared helper transport. Its first reply may take up to 5 seconds while the helper process starts. Until then the check is unknown, as for any check without a first reading. A Windows master volume of 0 is a detected mute, not an unknown. [Windows detector](002-mute-observations.md#windows-core-audio-detector)

## Risks and open details

Default can capture speech unheard by the meeting when conferencing state is unavailable. Strict can omit intended speech. Explain both before consent. Define stale, conflicting, denied and forged-signal classifications and detailed mode switching before enabling supported adapters.
