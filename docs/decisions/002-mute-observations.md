# Smart Mute Detection

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

The [approved Features specification, p. 4](../requirements/TraceMate-Features-2026-11-30.pdf#page=4) requires Smart Mute alongside manual controls.

## Problem

A conferencing mute button and a local microphone operate independently.

## Selected behavior

Combine local OS input checks, hardware silence, desktop-app controls and a Chrome/Edge extension for web calls. Recognize Arabic and English self-mute labels, ignore host controls, display the observed button text locally, and never take screenshots. Trust only the local adapter channel and test spoof rejection. Manual controls remain available and a manual pause cannot be cleared by a detector.

## Required platform coverage

Each cell tracks one required combination for FR-023. **Planned** means the adapter is still to be implemented. **Implemented** means the adapter exists and platform acceptance is pending. **Verified** requires a linked run with the relevant OS and app or browser versions, TraceMate revision and results in both modes. **Unsupported** records an evidenced compatibility limitation and requires a team decision on the affected requirement. It does not remove the combination from scope.

| Desktop client          | Windows | macOS                          |
| ----------------------- | ------- | ------------------------------ |
| Zoom Desktop            | Planned | Implemented (development only) |
| Microsoft Teams Desktop | Planned | Planned                        |
| Discord Desktop         | Planned | Planned                        |

| Web client          | Windows Chrome | Windows Edge | macOS Chrome | macOS Edge  |
| ------------------- | -------------- | ------------ | ------------ | ----------- |
| Google Meet         | Implemented    | Implemented  | Implemented  | Implemented |
| Microsoft Teams Web | Planned        | Planned      | Planned      | Planned     |
| Zoom Web            | Planned        | Planned      | Planned      | Planned     |
| Discord Web         | Planned        | Planned      | Planned      | Planned     |

Use the [platform test protocol](../TEST_STRATEGY.md#smart-mute-platform-verification). Default and Strict must satisfy their [separate mute policies](003-unknown-mute.md) on each required combination.

**Google Meet (Task 2.15).** The extension and its desktop check exist for all four browser cells. On Windows 10 the unpacked extension ran in Chrome 158.0.8127.108 and Edge 158.0.4370.61 against a synthetic Meet page with the real desktop app, in Default and Strict, in English and Arabic. No live Google Meet call and no macOS browser has been run, so no cell is **Verified**. [ADR 026](026-browser-extension-link.md) · [Run and procedure](../TEST_STRATEGY.md#browser-extension-task-215)

## Detector interface (Task 2.12)

Task 2.12 implements the shared interface in the desktop main process. Every check is a `MuteDetector` in [detector.ts](../../apps/desktop/src/main/mute/detector.ts) with a stable id, one of four kinds (`system-microphone`, `digital-silence`, `desktop-meeting-app`, `browser-meeting-app`), a label, `start`, `stop` and an event subscription. A detector reports `muted`, `unmuted` or `unknown` with a short reason, the time of the reading and, where it reads a control, the exact control text. It can also report `unavailable` or `error`. Main validates every event. An error, an unavailable source, a failed start, a malformed report, a detector that is stopped and a check that has not reported yet all become `unknown`. None of them counts as unmuted. Error details are not kept, because they may contain raw platform output. Control text is shown only in the local recorder and is never sent to the server. A reading older than the check's current reading is ignored.

System microphone detection and the browser extension ([Task 2.15](026-browser-extension-link.md)) use this interface. Each detector runs the shared [conformance suite](../../apps/desktop/tests/mute/detector-conformance.ts). A scripted detector drives the tests and demos. Task 2.14 tracks the unknown-state flow. [Policy evaluation](003-unknown-mute.md#policy-evaluation-task-212)

## System microphone detection (Task 2.13)

The task requester approved the cross-platform split on 2026-12-09. The [Phase 2 checklist](https://docs.google.com/spreadsheets/d/197R_VdoJLFhITXGpwwer7ZhPESYe_WUXecO_fONYnOo/edit#gid=426813003) tracks the three subtasks.

| Task   | Scope                                     | Status                                   |
| ------ | ----------------------------------------- | ---------------------------------------- |
| 2.13.1 | macOS system microphone mute detection    | Implemented for supported default inputs |
| 2.13.2 | Windows system microphone mute detection  | Implemented for supported default inputs |
| 2.13.3 | Cross-platform integration and acceptance | Implemented, physical acceptance pending |

### macOS Core Audio detector

The [native helper](../../apps/desktop/native/macos-system-mute.c) reads `kAudioDevicePropertyMute` and `kAudioDevicePropertyVolumeScalar` at the input scope and main element. It verifies each property's presence, status and byte count and accepts mute values of 0 or 1 and a finite `Float32` gain in the range 0 through 1. See the shared interpretation and device limitations below.

Chromium passes its `default` alias to the same Core Audio default input property. Named picks expose origin-scoped device IDs through `MediaDevices` and Electron has no supported UID lookup for those IDs. The detector supports the **System default** selection, including an external input selected in macOS Sound settings if it exposes compatible Core Audio properties. Named picks continue to capture their selected device under the existing policy and report unknown for this check. A label or enumeration order can match the wrong device. [Chromium's Core Audio mapping](https://chromium.googlesource.com/chromium/src/%2B/HEAD/media/audio/mac/audio_manager_mac.cc) and [device ID design](https://chromium.googlesource.com/chromium/chromium/%2B/HEAD/content/public/browser/media_device_id.h)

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

### Cross-platform interpretation (Task 2.13.3)

[Features, p. 4](../requirements/TraceMate-Features-2026-11-30.pdf#page=4) requires the laptop microphone check on both platforms for mute or volume 0. The native property probes on a MacBook Pro and a Windows Realtek endpoint independently changed gain and mute. Each helper now reports a validated mute flag as `muted`, else a validated scalar of exactly 0 as `volume-zero`. Either positive observation pauses both modes, even if the other property is unavailable. Both readings must clear to report `unmuted`. Any positive scalar, including the lowest nonzero step, clears only the volume test. The pipe carries just the fixed result code. [Apple volume property](https://developer.apple.com/library/archive/qa/qa1016/) · [Windows endpoint scalar](https://learn.microsoft.com/en-us/windows/win32/api/endpointvolume/nf-endpointvolume-iaudioendpointvolume-getmastervolumelevelscalar) · [Probe results and acceptance](../TEST_STRATEGY.md#cross-platform-system-mute-acceptance-task-2133)

Some macOS devices expose only per-channel controls or no main gain or mute control. Use the physical main scalar and mute properties at the input scope. Apple's [virtual main volume](https://developer.apple.com/documentation/audiotoolbox/kaudiohardwareservicedeviceproperty_virtualmainvolume) can represent a preferred channel layout when a device has no main control. We have no verified mapping from that layout or a channel control to all channels Chromium captures. A missing or unreadable property produces unknown unless the other property confirms a mute. A hardware switch that only cuts the signal remains outside these OS property checks. A named selection stays unknown when its origin-scoped ID cannot be mapped safely. A default route change or helper failure ends the binding for the current session. The next explicit Start creates a new binding.

The Task 2.13.3 checklist remains open until physical recording acceptance on macOS and Windows. The linked property probes, simulated recorder tests and ASAR smoke each cover a narrower verification scope.

## Zoom Desktop Accessibility prototype (macOS)

The [native helper](../../apps/desktop/native/macos-zoom-mute.m) verifies the signed `us.zoom.xos` process and binds its PID and kernel start time and the first uniquely identified `AXWindow` with `AXIdentifier=zm.meeting.window.main`. Within that window it reads the unique enabled direct child `AXButton` with `AXIdentifier=audio`. On Zoom Workplace 7.2.5 (90525) with macOS 26.7.3 on arm64, the English `AXDescription` was `Unmute my audio` when muted, `Mute my audio` when unmuted and `Join audio` when disconnected. The title and value were absent. The helper reads attributes and never performs an AX action. It returns fixed codes over the private pipe. Main maps the verified labels to local UI text without carrying a raw AX tree, meeting title, process identity or audio over the pipe.

Main waits 150 ms after each reply before polling again. Each request has a 300 ms deadline, and a known observation expires 300 ms after the request that produced it began. Timeout, expiration, malformed output, a changed binding and helper exit invalidate the last observation. Missing or ambiguous controls, a hidden toolbar, minimizing, unavailable Accessibility permission and disconnected audio also yield unknown. After binding, only the kernel ends the binding. A missing PID, a zombie or a different start time means the process ended, and the check stays unknown for the rest of the run. The helper has no run loop, so `NSRunningApplication.terminated` never changes, and the scoped live trial showed LaunchServices briefly listing no Zoom app while the same process kept answering. A Zoom lookup with no entries therefore no longer reads as a closed app while the kernel confirms the bound, signature-verified process. A second listed Zoom process is still ambiguous, and a kernel read failure yields unknown. Phase 1 observed four clean transitions with AX sample windows of 154–159 ms. Click-to-AX delay and the missed-transition rate were not measured.

The Phase 2 read-only search of the closed Zoom **Meeting** menu found no self-mic state item with the toolbar hidden, either with Zoom active or in the background. The prototype uses the meeting toolbar only. On the tested version, enabling **Keep meeting controls visible** restored the `audio` button and kept it exposed in the background. In Zoom Workplace, open **Settings → Meetings & webinars → In-meeting and in-webinar experience → Controls**. [Zoom settings reference](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0060612)

To opt in on macOS, launch the desktop dev server with `TRACEMATE_DEV_ZOOM_AX=1 TRACEMATE_RECORDER_MUTE_MODE=strict npm run dev -w @tracemate/desktop` and select Zoom for the test participant. The AX caller needs macOS Accessibility approval. The helper does not request that approval in the background. Development signing or rebuilding can change the attributed identity and require a fresh grant. The helper is excluded from production builds and the detector also checks that the renderer is a development renderer. The current Strict mode still has the legacy override. Production acceptance requires [ADR 034](034-leader-orchestrated-recording.md#recording-modes), recording privacy and consent evidence, a way to distinguish the intended desktop call from another Zoom call or Zoom Web, and per-version platform coverage. Arabic and menu-based detection have no verified mapping. [Scoped tests](../../apps/desktop/tests/macos-zoom-mute.test.ts)

## Risks and open details

Windows UI Automation, the pending macOS input-volume check and conferencing Accessibility adapters need feasibility evidence for each supported combination. Task 2.15 prototypes the MV3 bridge for Google Meet ([ADR 026](026-browser-extension-link.md)). Teams Web, Zoom Web and Discord Web still need adapters and evidence. Aim for roughly half a second where feasible. Teams and Discord on macOS may take about two seconds per Features. Device silence is a hardware signal, never proof of conferencing mute.
