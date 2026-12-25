# ADR 042 · Smart Mute: Default mode only

**Status** Decided on 2026-12-23 (DOC-02) and implemented in the same task. It is a deviation from [Features p. 4](../requirements/TraceMate-Features-2026-11-30.pdf#page=4), which also offers a Strict mode. The maintainer asked for it ("remove the whole strict mode thing… only maintain the default mode") and approved the deviation on 2026-12-23 (DOC-15). It supersedes [ADR 034 D7](034-leader-orchestrated-recording.md#recording-modes) (Strict and Compatibility), the Strict mode of [ADR 003](003-unknown-mute.md), the participant override of [ADR 025](025-unknown-mute-notice.md) and the Strict-only rules of [ADR 002](002-mute-observations.md). [FR-006](../requirements/SRS.md#fr-006), [FR-019](../requirements/SRS.md#fr-019), [FR-023](../requirements/SRS.md#fr-023) and [FR-024](../requirements/SRS.md#fr-024) apply.

## Context

The Features PDF describes two mute policies: by default, recording continues on the other checks when a check cannot tell whether the participant is muted, and "Strict mode pauses instead". ADR 034 D7 replaced them with Strict (the default, no override) and Compatibility (pauses, with the ADR 025 override), but that was never built: the desktop ran Default and Strict, chosen only by the `TRACEMATE_RECORDER_MUTE_MODE` environment variable, with the override in Strict. Today's only conferencing check outside development builds is the Google Meet extension, so Strict paused every Zoom, Teams, Discord and Other participant, and the override existed mainly to undo that.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | Smart Mute has one behaviour, the Features default. A detected mute, muted input or hardware silence pauses recording, and recording resumes automatically when the checks clear.                                                                                                                  |
| M2  | An unknown check, or a meeting app TraceMate has no check for, never pauses. Recording continues and the recorder screen names each check it cannot read, says the participant may be recorded while muted in the meeting, and points to Privacy stop. The notice shows only while recording runs. |
| M3  | Strict, Compatibility and the participant override are removed: the override IPC channel, preload method, notice and journal writes are gone, and there is no mode choice anywhere. `TRACEMATE_RECORDER_MUTE_MODE` is removed, so no value can turn recording off.                                 |
| M4  | Consent, withdrawal, the privacy-stop hold, authorization and meeting end still win over automatic start and resume, unchanged.                                                                                                                                                                    |
| M5  | The wire keeps `muteMode`. Heartbeats accept only `default`. Recording sessions, their reads and stored presence also accept `strict` (`StoredMuteMode`), so a recording made in Strict before this decision still uploads with the mode it was recorded in. No column is dropped.                 |
| M6  | The desktop journal keeps its `mute_mode` checks and the `recording_overrides` table, so a journal written before this decision still opens. Nothing writes override rows any more. No schema version is added.                                                                                    |
| M7  | The development-only Zoom checks (Windows and macOS) run in every session that passes their gate; neither depends on a mode.                                                                                                                                                                       |
| M8  | The panel no longer shows a participant's mode. `mute_unavailable` stays in the pause-reason vocabulary for heartbeats and journals from before this decision; this desktop never reports it.                                                                                                      |

## A Zoom mute stands until Zoom shows a change (M9, 2026-12-25)

**Status** Decided by the maintainer on 2026-12-25 and implemented for the development Zoom checks on macOS and Windows. Not Verified in a live call. It narrows M2.

**Rule.** The last known Zoom state stands until Zoom shows another one. If it was muted and Zoom can no longer be read (a hidden toolbar, a minimized window, a slow or failed read, a restarted check), recording stays paused until Zoom shows the microphone on. If it was unmuted, or never read, an unreadable Zoom keeps recording with the notice, as in M2.

**When the mute is forgotten.** After the user has been out of the call, or Zoom closed, for 2 seconds without a break, or when Zoom can never be read (no Accessibility permission, an unverified process). A new recording starts without a remembered state.

**Trade-off.** Speech is lost if the user unmutes while Zoom cannot be read, until it can be read again. On macOS the [Meeting menu](002-mute-observations.md#zoom-meeting-menu-on-macos-fr-023-2026-12-25) makes that rare; on Windows a hidden toolbar can cause it. A mute made while Zoom cannot be read is still missed until the next reading.

## Privacy trade-off

Strict was a privacy safeguard: it recorded only when every check confirmed the participant was unmuted. Without it, a participant who mutes only inside a meeting app TraceMate cannot read (Teams, Discord, Other, Zoom outside development builds, or Google Meet with the extension disconnected) is still recorded while the operating system's microphone is on. Only the OS microphone mute, hardware silence, the Google Meet extension and the Privacy stop protect them. The recorder notice says so during the meeting, and the [recording consent text](../legal/recording-consent.md) must say so before consent is given.

## Alternatives

- **Build Strict and Compatibility (ADR 034 D7).** It keeps the safeguard, but with today's detectors Strict pauses most participants, and both modes need a join-time choice, a schema change and more tests.
- **Keep Default and Strict as they were.** Strict stays reachable only through an environment variable, so participants could never choose it.
- **Drop `muteMode` from the wire and the databases.** Cleaner, but it needs migrations on both sides, a SQLite table rebuild, and it would refuse recordings made in Strict that are still waiting to upload.

## Consequences

- Fewer gaps in recordings, and no participant action is needed when a check is unavailable.
- Audio a participant meant to keep out of the meeting can be recorded in the cases listed above.
- A desktop from before this decision that still reports `strict` in its heartbeat is refused (400) until it is updated. Its recordings still upload.
- The Features deviation is approved by the maintainer (2026-12-23, DOC-15), like the other SRS deviations.
