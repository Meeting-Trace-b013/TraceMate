# Desktop recording persistence evidence

On 2026-12-08, the built TraceMate app running Electron 45.6.0 on macOS 26.7.3 (25G342), arm64, recorded from a Chromium synthetic input with a disposable Fastify and PostgreSQL backend. With a one-second chunk interval, the desktop started after consent, sealed the final chunk on quit and reopened idle with the same journal. Session scope matched the API's account, meeting and participant. The sequences and offsets were contiguous, the SHA-256 values matched the files and FFmpeg decoded every chunk with CRC checks. No physical microphone was used.

Baseline `fb021fd` and candidate `ca142f4` used the same storage failure fixture: a regular file at the disposable profile's `recordings` path. After consent and microphone enablement, Enter activated Start and the existing alert showed the storage failure. The candidate error wrapped and remained readable without horizontal scrolling at the minimum window size. The captures show the dark renderer at 100% zoom, 2× display scale and 900 × 608 or 360 × 408 viewport.

| State                                            | Capture                        |
| ------------------------------------------------ | ------------------------------ |
| Baseline storage failure                         | [900 × 608](before.png)        |
| Candidate storage failure                        | [900 × 608](after.png)         |
| Candidate storage failure at minimum window size | [360 × 408](after-compact.png) |

The separate macOS physical-microphone run verified SQLite and FLAC persistence across restarts, including after `SIGKILL` during recording. Its reported results and remaining manual checks are in the test strategy. [Task 2.10 manual acceptance results](../../TEST_STRATEGY.md#task-210-manual-acceptance-results)

The screenshot review exercised Enter on the focused Start control and wrapping. Tab traversal, 200% zoom and screen reader testing remain pending.
