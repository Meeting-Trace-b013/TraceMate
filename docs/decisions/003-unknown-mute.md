# Default and Strict mute policies

> **Superseded in part by [ADR 042](042-default-mute-only.md) (2026-12-23).** Strict is removed and Default is the only policy: a detected mute pauses, an unknown check keeps recording and is disclosed. This is a deviation from Features p. 4, which offers Strict as an option. The text below records the decision as it was made.

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately. [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)).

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

**Proposed; postponed beyond graduation by the maintainer on 2026-12-23 (DOC-15).** The documents leave these rules open, and the implemented default below stays in force until a later decision. Task 2.12 implements the documented default for each and changes nothing else:

1. **Unknown non-conferencing checks in Default.** The SRS and Features cover an unavailable conferencing check. Task 2.12 applies the general rule (unknown continues in Default) to the system-microphone and digital-silence checks as well. The alternative is to pause on those checks in both modes.
2. **Stale observations.** The shared policy controller applies no maximum age. A detector that stops reporting keeps its last reading unless it reports that its source is unavailable. Platform-wide freshness rules still need team agreement.
3. **Conflicting observations.** Each check is evaluated separately, and any muted check pauses. Conflicts between two meeting-app checks are not classified further.
4. **Mode switching.** The evaluator accepts a mode change at any time. Who may switch modes during a session, and whether the change is journaled as a pause boundary, are open.

Both system microphone detectors use a local request deadline. A lost or timed-out read makes the source unknown. The Windows first reply allows up to 5 seconds for process startup, during which the check is unknown. On both platforms a verified mute flag or exact zero input volume is a detected mute. Default continues on unknown system input under the rule above. Strict stays paused until every check clears, including a conferencing check. An invalidated system binding stays unknown through Pause or Resume of the current session. [Native system checks](002-mute-observations.md#cross-platform-interpretation-task-2133)

Task 2.14 adds the Strict unknown-state notice and the participant override. It leaves the rules above unchanged and records its own choices in [ADR 025](025-unknown-mute-notice.md).

Task 2.15 adds the Google Meet browser check for participants who chose Google Meet. It uses the rules above unchanged. For that participant the missing meeting-app blocker no longer applies, and Strict waits on the browser check instead. The browser tracker applies its own freshness rule to open item 2: a tab that stops reporting for 6 seconds becomes unknown. A closed tab, a lost extension and a link that is not running are unknown at once or within that window. [ADR 026](026-browser-extension-link.md#desktop-semantics)

## Risks and open details

Default can capture speech unheard by the meeting when conferencing state is unavailable. Strict can omit intended speech. Explain both before consent. Define stale, conflicting, denied and forged-signal classifications and detailed mode switching before enabling supported adapters.

## Amended by ADR 034

[ADR 034](034-leader-orchestrated-recording.md#recording-modes) replaces the two modes. **Strict** becomes the default: a detected or unknown mute pauses, with no override. **Compatibility** also pauses on unknown at first, then allows the participant's [ADR 025](025-unknown-mute-notice.md) override after a clear warning. The continue-on-unknown Default mode is retired, which settles proposal 1 above. The participant chooses the mode before accepting the recording request, and the leader cannot change it. Manual Pause and Stop are replaced by the privacy stop and its local hold, which the evaluator treats like today's Stop until the participant releases it. Withdrawal and an ended meeting still win over every observation. The table above stays accurate for the code until ADR 034 delivery step 7.
