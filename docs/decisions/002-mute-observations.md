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
| 2.13.2 | Windows system microphone mute detection  | Implemented for supported default inputs |
| 2.13.3 | Cross-platform integration and acceptance | Planned                                  |

### macOS Core Audio detector

The [native helper](../../apps/desktop/native/macos-system-mute.c) reads the selected input's main-element `kAudioDevicePropertyMute` on the input scope. It checks the property before reading it and accepts only the documented `UInt32` values 0 and 1. A gain setting, silence, channel-only controls, and the mute state of a conferencing app supply no reading for this check. The independent input-volume and digital-silence checks in FR-023 remain open.

Chromium passes its `default` alias to the same Core Audio default input property. Named picks expose origin-scoped device IDs through `MediaDevices` and Electron has no supported UID lookup for those IDs. The detector supports the **System default** selection, including an external input selected in macOS Sound settings if it exposes the main mute property. Named picks continue to capture their selected device under the existing policy and report unknown for this check. A label or enumeration order can match the wrong device. [Chromium's Core Audio mapping](https://chromium.googlesource.com/chromium/src/%2B/HEAD/media/audio/mac/audio_manager_mac.cc) and [device ID design](https://chromium.googlesource.com/chromium/chromium/%2B/HEAD/content/public/browser/media_device_id.h)

Electron main starts one read-only helper after verifying Start and closes it on Stop, device invalidation or a helper failure. The helper binds to the default device for that session and listens for route changes. It checks that the input is still the live default on each reading. Changing the default, losing the bound device, losing OS permission or losing the helper invalidates the check for the rest of that session. The next explicit Start establishes a new binding. Main polls about every 150 ms and treats a response at or after its 300 ms request deadline as unknown. The helper opens no microphone stream and uses no Accessibility permission. Main passes no device identity or audio over the pipe. The helper emits a fixed state or failure code and main allows only that protocol. See the [property probe, package check and physical acceptance steps](../TEST_STRATEGY.md#macos-system-mute-task-2131).

### Windows Core Audio detector

Task 2.13.2 adds the Windows check with the same transport. Both detectors share [one helper transport](../../apps/desktop/src/main/mute/system-mute-helper.ts) for polling, deadlines, reply limits, invalidation and cleanup. Each platform supplies its allowlisted replies and fixed reasons. The unchanged macOS tests pass against the shared transport. The `MuteDetector` interface and the policy are unchanged.

**Delivery.** The [helper](../../apps/desktop/native/windows-system-mute.cs) is a C# console program, as the Features Windows adapter specifies. The desktop build compiles it with the C# 5 compiler from .NET Framework 4.8, which ships with Windows 10 and 11. Builds need no SDK, Visual Studio or download, and the `windows-latest` runner has the same compiler. The 8.7 KB executable is kept unpacked beside the ASAR archive, like the macOS helper, and the package check runs it from there. Alternatives considered:

- **PowerShell with Add-Type.** Rejected. It compiles on every launch, which takes seconds. It depends on the execution policy and on AMSI script scanning, which endpoint protection often flags for inline COM interop.
- **A C++ helper.** Rejected for now. Every Windows developer would need the MSVC toolchain, and it gives no protocol or safety benefit at this polling rate.
- **.NET SDK or a self-contained .NET publish.** Rejected. It needs an SDK at build time, and a self-contained publish adds tens of megabytes.

The program runs on the in-box .NET Framework. Warm starts took about 90 ms on the development laptop. The first start of a newly built executable took 2.8 s while Microsoft Defender scanned it. The first reply therefore has a 5-second startup deadline, and every later reply keeps the 300 ms deadline. The helper is unsigned, like the macOS helper. Signing both executables is part of release packaging and is not yet configured.

**Reading.** The helper reads `IAudioEndpointVolume::GetMute` and `GetMasterVolumeLevelScalar` on the bound capture endpoint. It never activates an `IAudioClient`, opens a stream or changes a setting. It replies `muted`, `volume-zero`, `unmuted`, `unsupported` (no endpoint volume interface), `read-failed`, `device-changed` or `device-unavailable`. It sends no other text and no error details. With no capture endpoint, as on a CI runner, it replies `device-unavailable`.

**Device mapping.** Chromium passes the `default` and `communications` aliases to the renderer unhashed. It HMACs every other device ID per origin ([media_devices_util.cc](https://github.com/chromium/chromium/blob/716e8dea7d78c0516452cecc0e842b7c900e4230/content/browser/media/media_devices_util.cc#L245-L253), [aliases](https://github.com/chromium/chromium/blob/716e8dea7d78c0516452cecc0e842b7c900e4230/media/audio/audio_device_description.cc#L17-L18)). Its WASAPI input stream opens `default` with `GetDefaultAudioEndpoint(eCapture, eConsole)` and `communications` with `eCommunications` once, when the stream opens ([audio_low_latency_input_win.cc](https://github.com/chromium/chromium/blob/716e8dea7d78c0516452cecc0e842b7c900e4230/media/audio/win/audio_low_latency_input_win.cc#L1632-L1644), [core_audio_util_win.cc](https://github.com/chromium/chromium/blob/716e8dea7d78c0516452cecc0e842b7c900e4230/media/audio/win/core_audio_util_win.cc#L468-L475)). Main maps `default` to the helper argument `console` and `communications` to `communications`. The TraceMate picker hides the communications entry, so **System default** is the supported selection in practice. Main passes only that fixed role argument. A named pick keeps recording under the existing policy and reports unknown for this check. A label or enumeration order can match the wrong endpoint.

**Binding.** The helper resolves the endpoint for its role at startup and keeps it. It registers an `IMMNotificationClient`. A default-capture change for that role, the device's removal or a state other than active sets a flag. The helper also compares the current default endpoint and device state before and after every reading. Any mismatch or flag ends the binding for the rest of the session, as on macOS. A switch away and back between two polls also ends it. The next explicit Start rebinds. The OS microphone privacy setting is read through Electron before launch and around each reading. A denial ends the check.

**Volume 0.** Features p. 4 lists "muted or volume 0" for the Windows check, and [FR-023](../requirements/SRS.md#fr-023) requires an input-volume check. Windows exposes one master scalar per endpoint, independent of the mute flag. The probe on the development laptop changed each one without moving the other. Task 2.13.2 therefore reports a master scalar of exactly 0 as `muted` with its own reason, so both modes pause. A non-zero level, however low, is not a mute. The macOS input-volume check remains open. The 2.13.1 probe found that a macOS gain of 0 leaves the mute flag clear. Task 2.13.3 must either add the equivalent macOS gain check or record why the platforms differ. Until then, this difference is deliberate and documented.

Polling, the 300 ms deadline, the 32-byte reply limit, strict line parsing and the unknown outcomes match the macOS detector. A timeout, crash, missing executable, unexpected output or helper failure becomes unknown with a fixed reason. None of them counts as unmuted. See the [probe, package check and physical acceptance steps](../TEST_STRATEGY.md#windows-system-mute-task-2132).

## Risks and open details

Windows UI Automation, the pending macOS input-volume check and conferencing Accessibility adapters, and the MV3 bridge need feasibility evidence for each supported combination. Aim for roughly half a second where feasible. Teams and Discord on macOS may take about two seconds per Features. Device silence is a hardware signal, never proof of conferencing mute.
