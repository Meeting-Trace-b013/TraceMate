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

Task 2.12 implements the shared interface in the desktop main process. Every check is a `MuteDetector` in [detector.ts](../../apps/desktop/src/main/mute/detector.ts) with a stable id, one of four kinds (`system-microphone`, `digital-silence`, `desktop-meeting-app`, `browser-meeting-app`), a label, `start`, `stop` and an event subscription. A detector reports `muted`, `unmuted` or `unknown` with a short reason, the time of the reading and, where it reads a control, the exact control text. It can also report `unavailable` or `error`. Main validates every event. An error, an unavailable source, a failed start, a malformed report, a detector that is stopped and a check that has not reported yet all become `unknown`. None of them counts as unmuted. Error details are not kept, because they may contain raw platform output. Control text is shown only in the local recorder and is never sent to the server. A reading older than the check's current reading is ignored.

System microphone detection and the browser extension (Task 2.15) use this interface. Each detector runs the shared [conformance suite](../../apps/desktop/tests/mute/detector-conformance.ts). A scripted detector drives the tests and demos. Task 2.14 tracks the unknown-state flow. [Policy evaluation](003-unknown-mute.md#policy-evaluation-task-212)

## System microphone detection (Task 2.13)

The task requester approved the cross-platform split on 2026-12-09. The [Phase 2 checklist](https://docs.google.com/spreadsheets/d/197R_VdoJLFhITXGpwwer7ZhPESYe_WUXecO_fONYnOo/edit#gid=426813003) tracks the three subtasks.

| Task   | Scope                                     | Status                                   |
| ------ | ----------------------------------------- | ---------------------------------------- |
| 2.13.1 | macOS system microphone mute detection    | Implemented for supported default inputs |
| 2.13.2 | Windows system microphone mute detection  | Planned                                  |
| 2.13.3 | Cross-platform integration and acceptance | Planned                                  |

### macOS Core Audio detector

The [native helper](../../apps/desktop/native/macos-system-mute.c) reads the selected input's main-element `kAudioDevicePropertyMute` on the input scope. It checks the property before reading it and accepts only the documented `UInt32` values 0 and 1. A gain setting, silence, channel-only controls, and the mute state of a conferencing app supply no reading for this check. The independent input-volume and digital-silence checks in FR-023 remain open.

Chromium passes its `default` alias to the same Core Audio default input property. Named picks expose origin-scoped device IDs through `MediaDevices` and Electron has no supported UID lookup for those IDs. The detector supports the **System default** selection, including an external input selected in macOS Sound settings if it exposes the main mute property. Named picks continue to capture their selected device under the existing policy and report unknown for this check. A label or enumeration order can match the wrong device. [Chromium's Core Audio mapping](https://chromium.googlesource.com/chromium/src/%2B/HEAD/media/audio/mac/audio_manager_mac.cc) and [device ID design](https://chromium.googlesource.com/chromium/chromium/%2B/HEAD/content/public/browser/media_device_id.h)

Electron main starts one read-only helper after verifying Start and closes it on Stop, device invalidation or a helper failure. The helper binds to the default device for that session and listens for route changes. It checks that the input is still the live default on each reading. Changing the default, losing the bound device, losing OS permission or losing the helper invalidates the check for the rest of that session. The next explicit Start establishes a new binding. Main polls about every 150 ms and treats a response at or after its 300 ms request deadline as unknown. The helper opens no microphone stream and uses no Accessibility permission. Main passes no device identity or audio over the pipe. The helper emits a fixed state or failure code and main allows only that protocol. See the [property probe, package check and physical acceptance steps](../TEST_STRATEGY.md#macos-system-mute-task-2131).

## Risks and open details

Windows Core Audio and UI Automation, the pending macOS input-volume check and conferencing Accessibility adapters, and the MV3 bridge need feasibility evidence for each supported combination. Aim for roughly half a second where feasible. Teams and Discord on macOS may take about two seconds per Features. Device silence is a hardware signal, never proof of conferencing mute.
