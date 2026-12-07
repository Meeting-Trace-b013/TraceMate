# Smart Mute Detection

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

The [approved Features specification, p. 4](../requirements/TraceMate-Features-2026-11-30.pdf#page=4) requires Smart Mute alongside manual controls.

## Problem

A conferencing mute button and a local microphone operate independently.

## Selected behavior

Combine local OS input checks, hardware silence, desktop-app controls and a Chrome/Edge extension for web calls. Recognize Arabic and English self-mute labels, ignore host controls, display the observed button text locally, and never take screenshots. Trust only the local adapter channel and test spoof rejection. Manual controls remain available and a manual pause cannot be cleared by a detector.

## Required platform coverage

Each cell tracks one required combination for FR-023. **Planned** means the adapter is still to be implemented. **Implemented** means the adapter exists and platform acceptance is pending. **Verified** requires a linked run with the relevant OS and app or browser versions, TraceMate revision and results in both modes. **Unsupported** records an evidenced compatibility limitation and requires a team decision on the affected requirement. It does not remove the combination from scope.

| Desktop client          | Windows | macOS   |
| ----------------------- | ------- | ------- |
| Zoom Desktop            | Planned | Planned |
| Microsoft Teams Desktop | Planned | Planned |
| Discord Desktop         | Planned | Planned |

| Web client          | Windows Chrome | Windows Edge | macOS Chrome | macOS Edge |
| ------------------- | -------------- | ------------ | ------------ | ---------- |
| Google Meet         | Planned        | Planned      | Planned      | Planned    |
| Microsoft Teams Web | Planned        | Planned      | Planned      | Planned    |
| Zoom Web            | Planned        | Planned      | Planned      | Planned    |
| Discord Web         | Planned        | Planned      | Planned      | Planned    |

Use the [platform test protocol](../TEST_STRATEGY.md#smart-mute-platform-verification). Default and Strict must satisfy their [separate mute policies](003-unknown-mute.md) on each required combination.

## Detector interface (Task 2.12)

Task 2.12 implements the shared interface in the desktop main process. Platform detection is still **Planned**. Every check is a `MuteDetector` in [detector.ts](../../apps/desktop/src/main/mute/detector.ts) with a stable id, one of four kinds (`system-microphone`, `digital-silence`, `desktop-meeting-app`, `browser-meeting-app`), a label, `start`, `stop` and an event subscription. A detector reports `muted`, `unmuted` or `unknown` with a short reason, the time of the reading and, where it reads a control, the exact control text. It can also report `unavailable` or `error`. Main validates every event. An error, an unavailable source, a failed start, a malformed report, a detector that is stopped and a check that has not reported yet all become `unknown`. None of them counts as unmuted. Error details are not kept, because they may contain raw platform output. Control text is shown only in the local recorder and is never sent to the server. A reading older than the check's current reading is ignored.

The Windows system-mute detector (Task 2.13), the unknown-state flow (Task 2.14) and the browser extension (Task 2.15) implement this interface without changing it. Each detector runs the shared [conformance suite](../../apps/desktop/tests/mute/detector-conformance.ts). A scripted detector drives the tests and demos. [Policy evaluation](003-unknown-mute.md#policy-evaluation-task-212)

## Risks and open details

Windows Core Audio and UI Automation, macOS input volume and Accessibility, and the MV3 bridge need feasibility evidence for each supported combination. Aim for roughly half a second where feasible. Teams and Discord on macOS may take about two seconds per Features. Device silence is a hardware signal, never proof of conferencing mute.
