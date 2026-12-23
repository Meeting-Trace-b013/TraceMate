# ADR 025 · Unknown mute notice and participant override

> **Superseded in part by [ADR 042](042-default-mute-only.md) (2026-12-23).** The participant override, its IPC channel, preload method and journal writes are removed, because without Strict an unknown check never pauses. The notice remains as a polite status saying recording continues and naming each unreadable check. The `recording_overrides` table stays readable for older journals. The text below records the decision as it was made.

**Status** Implemented for Task 2.14 on 2026-12-09. [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)). The rules within the accepted [ADR 003](003-unknown-mute.md) policy are implementation choices. The rules in [Proposed details](#proposed-details-accepted-2026-12-23) were accepted as implemented on 2026-12-23 (DOC-18) for the notice that remains; the override rules among them are removed by ADR 042, and server-side audit of overrides (item 5) is not built and is postponed beyond graduation. [FR-022](../requirements/SRS.md#fr-022), [FR-024](../requirements/SRS.md#fr-024), [FR-025](../requirements/SRS.md#fr-025), [NFR-001](../requirements/SRS.md#nfr-001) and [NFR-003](../requirements/SRS.md#nfr-003) apply. The functional source is Features section 4.4 (Mute detection and privacy).

## Behavior

| Mode    | A check is unknown                                                                                                                                                                             | A check is muted                                 |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Strict  | Recording pauses with `mute_unavailable`. The participant sees a notice and can choose **I'm unmuted, record anyway** or stay paused. The choice is an override and is journaled.              | Pauses with `mute_detected`. No override exists. |
| Default | Recording continues, as [ADR 003](003-unknown-mute.md) decides. The notice discloses which checks are unknown but allowed (`allowedUnknown`). There is no override, because nothing is paused. | Pauses with `mute_detected`. No override exists. |

Unknown covers a missing meeting-app check, an unavailable source, an error, a malformed report, a stopped detector and a detector that has not reported yet.

**Mode names.** The Features document calls the pause-on-unknown behavior "Strict policy (default)". The SRS and the code name two modes, Default (continues on unknown) and Strict (pauses on unknown), and `default` remains the selected mode. This ADR implements against the code's names and renames nothing. The wording difference is flagged for the team to reconcile in the Features text or the SRS.

## What an override can and cannot do

The override clears only the unknown blockers of the checks it covers. The pure evaluator `evaluateRecordingPolicy` takes the override as an input and gives the covered unknown checks the verdict `overridden`. It never changes the other blockers, so the override can never clear a detected mute, missing or withdrawn consent, a manual Pause, Stop, a finished meeting, a lost or denied microphone or a failed authorization check. Observations still never clear consent, Pause or Stop. Default ignores an override input.

## Scope and end conditions (implemented choice)

An override covers only the checks that were unknown after checking when the participant chose it, plus the missing conferencing check if that was a blocker. It belongs to the current session and lives only in the policy controller's memory.

It ends when:

| End reason     | Condition                                                                          |
| -------------- | ---------------------------------------------------------------------------------- |
| `participant`  | The participant chooses **End override**.                                          |
| `known_state`  | A covered check reports muted or unmuted.                                          |
| `muted`        | Any check reports muted. Muted wins and recording pauses at once.                  |
| `new_unknown`  | A check that was not covered becomes unknown. The notice shows again.              |
| `manual_pause` | The participant pauses. Resume clears the Pause only, so the override stays ended. |
| `stop`         | The participant stops.                                                             |
| `consent`      | Consent leaves granted. Granting again does not restore the override.              |
| `mode_switch`  | The mode changes in either direction.                                              |
| `session_end`  | The policy stops with the recording session.                                       |

A new controller is created for each recording session, so an override never survives a restart, a crash or recovery. Recovery marks an unclosed session Interrupted and leaves the microphone idle ([ADR 024](024-recording-lifecycle.md)).

## Authority

Only the participant can start or end an override, through `tracemate:recording-override`. The handler is registered with `registerTrustedHandlers`, so main validates the sender frame and renderer URL first. It accepts exactly a lowercase session UUID and the action `start` or `end`, and it applies the request only when the session ID is the open session. A request for another or finished session, a forged or replayed request, or a malformed one is refused without reaching the controller. Detectors, the future browser extension channel and web pages have no path to the controller's override methods. The controller also refuses a start in Default, with a detected mute, without granted consent, under a manual Pause or Stop, and while checks are still starting.

## Resume path

The override clears the policy blocker. The recorder then follows the existing [ADR 024](024-recording-lifecycle.md) path: `authorization.refresh(participant, 'resume')`, a journaled resume edge and a new capture generation with a fresh stream and worklet. The override has no shortcut around them. Like a manual Resume, the participant's choice applies at once and skips the 250 ms settle window, because the settle window exists for flapping observations.

## Startup: checking versus unknown after checking (implemented choice)

A check holds `unknown` with basis `awaiting` until its first reading, so Strict starts paused. The snapshot reports `checking` while any check is still `awaiting` within a 3,000 ms grace period (`defaultUnknownNoticeDelayMs`). The screen then shows a quiet "Checking" line, no warning and no override. The notice appears when every check has reported or the grace period ends, whichever is first. A normal start, where system detectors answer within their bounded first reading, never flashes a warning. The decision itself is unchanged: Strict stays paused during the grace period.

## Local journal

SQLite schema v4 adds `recording_overrides`, one row per start and end edge: session ID, sequence, event, mode, a JSON list of detector IDs with their observation basis, whether the missing conferencing check was covered, the end reason, elapsed milliseconds and the UTC time. The migration only adds a table, so v3 rows keep their values and order. The table stores no control text, observation reasons, screenshots, audio or meeting content. The store rebuilds each record field by field, and the schema constrains end reasons. The journal lives beside `recording_events`, which keeps recording the pause and resume edges.

The override is not uploaded. No documented contract carries it ([contract notes](../api/CONTRACT_NOTES.md)), and this task adds no endpoint. Server-side audit of overrides is a follow-up that needs an approved contract and a retention decision.

## Notice (renderer)

The notice reads the policy snapshot that main already broadcasts. In Strict it lists each unknown check with its label, basis and short reason, says that recording is paused and what ends an override, and offers **I'm unmuted, record anyway** and **Stay paused** (a manual Pause). While an override is active, a persistent status block states "Override on", lists the covered checks and offers **End override**. In Default it discloses the unknown but allowed checks. The notice never shows the exact control text. It uses the existing notice tokens, a left-edge bar and bold lead text so meaning does not depend on colour, logical CSS properties for right-to-left safety, `role="alert"` for the Strict pause, `role="status"` for the others and focus management that follows only the participant's own action. The app has no localization layer today, so the copy is English only. Arabic copy and layout verification belong with the localization work.

## Proposed details (accepted 2026-12-23)

1. **Override scope and end rules** above, including that a new unknown check ends the override instead of being absorbed into it.
2. **The 3,000 ms "still checking" grace period.** It affects only the notice. Strict stays paused throughout.
3. **The `overridden` check verdict** and the `override` and `checking` snapshot fields.
4. **The schema v4 override journal shape**, and keeping it local without upload.
5. **Server-side audit of overrides.** It needs an approved contract and retention rules.
6. **The Features/SRS mode-name difference** described above.
7. **Applying an override to a missing conferencing check.** Strict then records without any conferencing mute control, which is the same exposure as Default for that check.

## Risks

An override relies on the participant's own statement that they are unmuted. If the statement is wrong, speech muted in the meeting can be captured and saved on the participant's computer. The persistent indicator, the automatic end on any detected mute and the local journal limit that exposure. The override gives no server-visible audit yet, so a reviewer cannot see it.

## Amended by ADR 034

The override exists only in the new **Compatibility** mode, offered after a clear warning. **Strict**, now the default, offers no override. All scope and end rules above stay. An override additionally never bypasses a privacy hold. This settles proposal 6: the Features wording and the SRS now agree that the default pauses on unknown. **Stay paused** leaves recording paused without creating a manual pause, because manual Pause is removed ([ADR 034](034-leader-orchestrated-recording.md#recording-modes), delivery step 7).

[Traceability](../requirements/TRACEABILITY.md#task-214--unknown-mute-notice-and-override) · [Test evidence](../TEST_STRATEGY.md#unknown-mute-notice-and-override-task-214)
