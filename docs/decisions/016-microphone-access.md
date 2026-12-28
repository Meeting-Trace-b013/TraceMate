# ADR 016 · Desktop microphone access

**Status** Proposed for Task 2.8 on 2026-12-06. [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)). The Task 2.8 brief specifies the narrowest grant described here. Team acceptance follows review of the Task 2.8 PR. [FR-006](../requirements/SRS.md#fr-006), [FR-009](../requirements/SRS.md#fr-009), [FR-038](../requirements/SRS.md#fr-038) and [NFR-001](../requirements/SRS.md#nfr-001) apply. [ADR 001](001-participant-recording.md) limits capture to the participant's own microphone.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Problem

Electron previously denied every permission, so the renderer could not open a microphone. The recorder needs the participant's chosen input. Capture must still exclude video, screen content and other devices.

## Selected behavior

- **Permission requests.** Main grants only a `media` request whose media types are exactly `audio`. The request must come from the main frame, and both the requesting URL and the web contents URL must be the app's own renderer document. The comparison ignores only the fragment and the case of a Windows drive letter, which Chromium writes in upper case. Video, mixed audio and video, empty media lists, subframes, other documents and every other permission are denied. HID, serial and USB device permissions are denied explicitly.
- **Permission checks.** Audio `media` checks from the same renderer origin and main frame are allowed so Chromium can reveal input device names. All other checks are denied.
- **Operating system consent.** Before granting audio, main asks for macOS microphone consent through `systemPreferences` when the user has not yet decided. On Windows, main reads the privacy setting and denies audio when Windows blocks it. A typed, sender-validated preload method opens the fixed macOS or Windows microphone settings page. The renderer never supplies a URL.
- **Device choice.** The renderer remembers the chosen device ID in local storage. When that device is absent, it falls back to the Chromium system-default alias, then the first input. It returns to the saved device when it reappears. Device IDs are per-origin identifiers and contain no audio.
- **Metering only.** The meter opens the device with echo cancellation, noise suppression and automatic gain control disabled so the level reflects raw input. The analyser is not connected to the output. The stream and AudioContext are released on device change, unmount and page hide.

## Alternatives

Granting all media from the app origin is simpler, but it would also allow camera and screen requests. Requesting access only from the renderer would leave macOS prompting outside TraceMate's control, so main asks first.

## Risks and open details

- Packaged macOS builds need `NSMicrophoneUsageDescription` in the app's Info.plist. The [internal beta](045-internal-beta.md) sets it. Release packaging ([FR-036](../requirements/SRS.md#fr-036)) is still planned. Development runs use Electron's bundle.
- Windows reports the global microphone privacy setting. Other blocks, such as a device disabled by a driver, appear as a failed open with a generic explanation.
- [ADR 022](022-recorder-core.md) records the Task 2.9 capture constraints. The metering constraints above are not a capture decision.
- Accessibility access for FR-038 belongs to the Smart Mute adapters and remains planned.

## Amended by ADR 034

The permission grant rules above do not change. Under [ADR 034](034-leader-orchestrated-recording.md#automatic-start-stop-and-recovery), main asks for operating-system microphone access when an accepted participant's recording is due to start, not when a button is pressed. A denial shows its state with **Open settings**, and recording starts once access is granted. The microphone is opened only while a TraceMate window shows the meeting's recording notice, never from a hidden app. A microphone change starts a new recording session after fresh authorization.
