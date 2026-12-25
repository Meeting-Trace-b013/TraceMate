# Desktop recording corrective evidence

> **Superseded in part (DOC-23, 2026-12-26).** There is no in-meeting decline, and a withdrawal is made in Settings and is not final ([ADR 037](../../decisions/037-account-recording-consent.md)). The captures below record the corrective review as run.

Reviewed on macOS 26.7.3 in built Electron 45.6.0 with the local Fastify and PostgreSQL services and disposable fixtures. The review used Chromium's synthetic microphone. Physical microphone, audio continuity and accessibility checks on supported platforms remain pending.

The baseline at `b2a9e70` reopened consent choices over an existing grant. Choosing decline restored the metering UI. Withdrawing through the API left the desktop able to start and write FLAC under the cached grant. The [earlier consent baseline](../AUDIT.md#baseline-evidence) also records the original choice layout.

| Candidate evidence                                          | Observed result                                                                                     |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [Reopen a declined meeting](declined.png)                   | The saved decline is visible. There is no automatic prompt or microphone access.                    |
| [Record after explicit grant and enablement](recording.png) | Captured and elapsed clocks have distinct labels. The device is locked. Stop releases both streams. |
| [Withdraw through the API during recording](withdrawn.png)  | The local recorder ends, the microphone is released and the visible state becomes withdrawn.        |

The same Electron run verified explicit decline over an older grant through the typed bridge, local withdrawal from the UI, meeting end, unavailable authorization, leaving and sign-out. FFmpeg decoded the synthetic FLAC files, and ffprobe reported 16 kHz mono throughout. [Manual acceptance procedure](../../TEST_STRATEGY.md#desktop-recording-corrective-checks)
