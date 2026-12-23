# Task 2.23 · Two-laptop regression and acceptance

Use one MacBook (Apple Silicon), one Windows x64 laptop, one disposable API, and the same exact Git commit on both laptops. This run measures capture and recovery on each laptop and how the operators enter, leave and recover. The API audio intake and Python workers have their own standalone checks. Desktop upload, processing coordination, cross-track time alignment, echo separation, automatic summary and review are later work.

A synthetic run supplies separate evidence from this physical protocol. Use the [development platform verification policy](GIT_WORKFLOW.md#development-platform-verification) and [tracker](CROSS_PLATFORM_VERIFICATION.md) if the paired devices are unavailable. Complete applicable physical checks on the promotion or release candidate.

## Cumulative matrix

**Verified** applies to the evidence and scope stated in the row. **Implemented** means runnable code exists. **Partially verified** means a narrower test passed. **Blocked** identifies a missing prerequisite. **Not integrated** means the standalone code has no production connection to the other stages. The checklist establishes task names, and its checkmarks record delivery independently of acceptance. [Phase 2 checklist](https://docs.google.com/spreadsheets/d/197R_VdoJLFhITXGpwwer7ZhPESYe_WUXecO_fONYnOo/edit#gid=426813003) · [Traceability](../requirements/TRACEABILITY.md)

| Task                              | Implementation and cumulative acceptance                                                                                       | Scope of evidence and open check                                                                                                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1 API and migrations            | Verify health, PostgreSQL apply/reapply and persistence in the integration suite.                                              | Implemented. Disposable database and deployment run cover the exercised revisions.                                                                                                                                        |
| 2.2 Accounts and sessions         | Register, sign in, reject invalid/expired/revoked sessions and verify recovery after restart.                                  | Implemented. PostgreSQL exercises the 24-hour session contract. Both laptops sign in normally.                                                                                                                            |
| 2.3 Projects and roles            | Verify Leader, Co-Leader and Member route capabilities, the Host gate and outsider isolation in PostgreSQL.                    | Implemented. Physical scenario uses a Leader and a Member. The Co-Leader and review-grant cases are exercised by API tests.                                                                                               |
| 2.4 Meetings and consent          | Test scheduling and lifecycle, own attendance, live-only grants, decline and withdrawal.                                       | Implemented. Shared fixture starts a real live TraceMate meeting without attendance or consent.                                                                                                                           |
| 2.5 Audio intake                  | Send independent synthetic FLAC streams to API, verify checksum, idempotency, authorization, cutoff and stored bytes.          | Implemented at API boundary. Desktop upload is **Not integrated**.                                                                                                                                                        |
| 2.6 Deployment                    | Validate Docker readiness, service outages, restart/session persistence, graceful exit, and isolated encrypted backup/restore. | Partially verified on disposables. Named HTTPS and scheduled backup deployment require a configured Access tenant and host.                                                                                               |
| 2.7 Desktop sign-in and join      | Use Electron UI through a real API. Verify sign-in, role, live list and pre-consent/decline/withdrawal.                        | Implemented. Synthetic Electron and physical steps generate separate evidence.                                                                                                                                            |
| 2.8 Device picker and meters      | Verify selection and timer logic, then actual permission, level and capture time on each laptop.                               | Partially verified. OS and device behavior require physical runs.                                                                                                                                                         |
| 2.9 Recorder core                 | Verify independent 16 kHz mono FLAC chunks and captured samples using FFmpeg and SQLite.                                       | Partially verified. Test fixture audio and real microphones have separate evidence.                                                                                                                                       |
| 2.10 SQLite and local persistence | Exercise staged recovery and foreign keys, file integrity and stable restart.                                                  | Partially verified. Inspect locally saved files on each laptop.                                                                                                                                                           |
| 2.11 Lifecycle and recovery       | Exercise manual edges, authorization lease, crash reopen and capture-device loss.                                              | Partially verified. Real abrupt exit and unplug remain explicit rows.                                                                                                                                                     |
| 2.12 Detector interface           | Check report validation, polling and pause/resume with scripted observations.                                                  | Verified within deterministic detector and policy suites.                                                                                                                                                                 |
| 2.13.1 macOS native               | Exercise Core Audio helper build, package, and actual mute/zero-volume state.                                                  | Partially verified by native property and package runs. Physical recorder gating is separate.                                                                                                                             |
| 2.13.2 Windows native             | Exercise x64 Core Audio helper build, package, console/communications aliases and mute/volume.                                 | Partially verified by prior property evidence. Rerun Windows package and recording on the pinned revision.                                                                                                                |
| 2.13.3 Integration                | Compare two helpers and policy, test device routing, denial and recovery, drop stale PCM, verify files.                        | Partially verified with fake helpers and individual property probes. Two-laptop physical result pending.                                                                                                                  |
| 2.14 Unknown mute notice          | An unknown check keeps recording and the notice names it (ADR 042 removed Strict and the override).                            | Verified for the deterministic policy, SQLite and UI cases. Physical state transitions remain to run.                                                                                                                     |
| 2.15 Google Meet extension        | Test build, local link and fixture reports. Pair and toggle the real Meet microphone on Chrome and Edge.                       | Partially verified by automation and a prior Windows fixture page. Real Meet remains pending. Other apps are outside this prototype.                                                                                      |
| 2.16 Scoring toolkit              | Validate a synthetic labelled set and run both aligners.                                                                       | Verified for shipped synthetic examples. Real labelled data stays private.                                                                                                                                                |
| 2.17 Speech benchmark             | Run benchmark runner tests and score the committed examples.                                                                   | Runner implemented. First run on two read recordings: Cohere `cohere-transcribe-2.0` 9.2% WER, now first ([ADR 032](../decisions/032-cohere-speech-engine.md#task-217-benchmark)). The consented labelled set is pending. |
| 2.18 Mixed-language and hints     | Capture the markers below and keep a private reference. Compare mixed, Arabic and hints on a declared labelled set.            | Measured on one read recording: auto with hints was the best ([ADR 031](../decisions/031-speech-language-approach.md), Proposed). Not verified.                                                                           |
| 2.19 Speech stage                 | Run pytest on scripted engines and optional Silero CPU VAD.                                                                    | Standalone stage implemented. Server queue and reads from stored recordings are **Not integrated**.                                                                                                                       |
| 2.20 Label sample transcripts     | Validate synthetic transcripts and expected evidence, owners and dates.                                                        | Verified for committed synthetic fixtures.                                                                                                                                                                                |
| 2.21 Extraction prototype         | Exercise scripted provider order and evidence-linked proposals.                                                                | Standalone worker implemented. Live provider evaluation is separate and the server/UI pipeline is **Not integrated**.                                                                                                     |
| 2.22 Extraction checks            | Test evidence references, owner matching, relative dates and deterministic scoring.                                            | Verified within the standalone fixture suite. Same-job persistence and review are **Not integrated**.                                                                                                                     |

## Local automated runs

Use a clean checkout, Node.js 24 with npm 11, Python 3.12, Docker Desktop with Compose 2.24.4 or later, and FFmpeg with ffprobe on PATH. macOS needs the Xcode command line tools and `age` for the encrypted backup smoke. Windows needs the x64 .NET Framework 4.x C# compiler used by the desktop build, an interactive desktop session and Docker Linux containers.

```sh
./scripts/acceptance/run-macos.sh --local
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\acceptance\run-windows.ps1 -Local
```

Use `--python <path>` on macOS or `-Python <path>` on Windows for a custom Python 3.12 executable. The `--local` or `-Local` option adds the optional speech runtime and a second pytest run with Silero. The tests use synthetic signals and scripted model responses rather than paid model APIs. The default and pure-Python aligner runs are separate. The Windows runner records the existing POSIX backup host tool as skipped.

The runner performs the npm gates, the current package smoke, disposable PostgreSQL integration, isolated deployment and recovery, a real Electron UI test using Chromium synthetic audio, and the standalone worker suites. It prints the private report directory. `report.json` contains the OS, revision, dirty state, timestamps, each command's exit code and available test counts. Numbered logs and the synthetic Electron profile stay outside Git. A required check failing makes the runner exit 1. Check any skip reason even on exit 0. The runner gives PostgreSQL integration, API recovery and Electron capture a disposable Compose project. The encrypted backup smoke starts a second project with fresh PostgreSQL and audio volumes, its own credentials and a fixed loopback API port for backup restarts. Each project is torn down with its volumes even if a check fails. The shared meeting server and its data stay outside both projects. The regression suite still runs under the existing GitHub Actions jobs when available.

The [browser extension tests](../../apps/desktop/tests/browser-extension-e2e.test.ts) pair the real loopback protocol to an extension fixture, exercise mute updates, and check ordinary failure and stale-report paths. The [prior browser fixture run](../TEST_STRATEGY.md#live-browser-run-on-windows-2026-12-10) used Chrome and Edge. The following live pairing case still requires real browser and meeting participants.

## Prepare the shared disposable server

On a trusted private LAN with both laptops, start the server from the exact checkout selected for the test. The command must receive a new directory outside the checkout. Docker publishes the test API on the selected private interface and keeps PostgreSQL on loopback and Redis unpublished. The LAN hop uses HTTP. Use only these disposable credentials and the scripted test phrases. For an untrusted or remote network, use an already authorized private HTTPS origin instead. Secure staging and Cloudflare Access have their own procedure.

```sh
host=$(ipconfig getifaddr en0)
private_parent=$(mktemp -d)
node scripts/acceptance/server.mjs start "$private_parent/server" --bind "$host" --port 4323
```

The fixture is in `$private_parent/server/fixture.json` with private permissions. It contains the Leader for macOS, the Member for Windows, a project and one live meeting. The server confirms outsider isolation before adding the member and leaves attendance and consent for the actual UI. Transfer the appropriate disposable sign-in details over the team's private channel. Keep the full file, database password and pairing codes out of PRs and transcripts.

On **both** laptops, keep the same local relay running in a terminal. Substitute the host IP shown by the server. Health must succeed from **both** laptops. The relay can only bind loopback and forwards to the specified private test server. It makes the desktop origin identical on both machines without relaxing the application's origin rules.

```sh
node scripts/acceptance/relay.mjs http://<host-ip>:4323
```

Open `http://127.0.0.1:14323/api/v1/health` locally, or run `curl --fail http://127.0.0.1:14323/api/v1/health` on macOS and `Invoke-RestMethod http://127.0.0.1:14323/api/v1/health` in PowerShell. Confirm `status: ok`. Record a UTC sample using `date -u` or `[DateTime]::UtcNow.ToString('o')`, the git commit, and clock synchronization status on each laptop. Use headsets to limit acoustic bleed while leaving microphones available for capture. Start with physical microphone permissions granted and actual media flags at their defaults. Keep the two profiles separate. Example commands after the automated build:

```sh
profile=$(mktemp -d)
env -u ELECTRON_RUN_AS_NODE TRACEMATE_API_URL=http://127.0.0.1:14323 \
  TRACEMATE_RECORDER_CHUNK_MS=1000 \
  TRACEMATE_RECORDING_DIAGNOSTICS=1 \
  ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  ./apps/desktop "--user-data-dir=$profile"
```

```powershell
$profile = Join-Path $env:TEMP ("TraceMate-Acceptance-" + [guid]::NewGuid())
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$env:TRACEMATE_API_URL = 'http://127.0.0.1:14323'
$env:TRACEMATE_RECORDER_CHUNK_MS = '1000'
$env:TRACEMATE_RECORDING_DIAGNOSTICS = '1'
.\node_modules\electron\dist\electron.exe .\apps\desktop "--user-data-dir=$profile"
```

Keep the profile path for crash recovery and verification. Smart Mute has one mode ([ADR 042](../decisions/042-default-mute-only.md)), so no restart changes it.

## Physical script and timestamps

Before starting the script, agree to record only the lines below. Initialize a private evidence row for every step on each OS. Use a UTC start time **T0** announced by the moderator. The offsets are target cues. Record actual UTC times and pause the schedule when an operation needs more time. Start a numbered take after each restart. Use headphones at comfortable volume. Stop before switching browser, input or network unless change during recording is the case under test.

| Cue     | Action                                                                                                                                                                                                                                                                            | Expected evidence                                                                                                                                                                                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T−02:00 | Mac Leader signs in and confirms project role and live meeting. Windows member signs in, confirms role, opens the meeting list and waits.                                                                                                                                         | Both see the same project and live meeting. Capture is idle. Leader, Co-Leader, Member and Host authorization for writes is checked separately in the API suite.                                                                                                       |
| T+00:00 | Mac joins, chooses Google Meet, grants recording consent, enables **System default**, confirms meter and starts in Default. Say `Mac starts one`.                                                                                                                                 | No audio before the grant or Start. With a missing browser reading, Default shows the notice and records when the system is clear.                                                                                                                                     |
| T+00:20 | Windows opens Join, selects Google Meet and first declines. Confirm controls stay unavailable and no local capture starts. Select **Review recording consent**, grant, enable its default microphone and Start. Say `Windows joins two`.                                          | Mac audio continues. The arriving participant has a separate local session and no capture predating their own grant and Start.                                                                                                                                         |
| T+00:50 | Mac says `Mac project check, task twenty-three`. Windows says `ويندوز جاهز، هنبدأ التسجيل دلوقتي`.                                                                                                                                                                                | Record the actual cue and later confirm the local primary voice and marker on each track.                                                                                                                                                                              |
| T+01:10 | Say together for four seconds. Mac says `هنراجع الـ backend بعد الـ meeting`. Windows says `Windows overlap, بنراجع الـ timeline`.                                                                                                                                                | Each local track has its own continuous capture during the overlap. Record observed bleed as an observation. Cross-device diarization and alignment are outside this run.                                                                                              |
| T+01:35 | Mac presses Pause, says `Mac excluded manual`, waits three seconds, then Resume and says `Mac resumed`. Windows continues speaking `Windows kept going`. Repeat with the laptops swapped.                                                                                         | Capture time freezes only for the paused laptop. Resume needs fresh authorization. Saved track has a gap with matching captured-sample checkpoint and excludes its local paused marker.                                                                                |
| T+02:30 | On one laptop at a time, execute the [native mute procedure](../TEST_STRATEGY.md#cross-platform-system-mute-acceptance-task-2133). Toggle system mute, gain 0, small nonzero gain, manual hold through unmute, then Stop and new Start.                                           | **Mute checks** shows the OS state and reason. Detect mute/zero volume in roughly 0.5 s where available. Measure resume independently. An unsupported control remains unknown. Other laptop remains unaffected.                                                        |
| T+04:30 | Join the same live Google Meet call on both browsers and follow the [pairing procedure](../TEST_STRATEGY.md#manual-acceptance-with-a-live-google-meet-call). One at a time toggle own Meet mute, unmute and use a host-only control where available. Repeat on the other browser. | Own mute pauses the bound recorder. Host-only control leaves the check unchanged. Record OS, browser/version, button locale, extension ID and timing. A fixture Meet page counts only as synthetic.                                                                    |
| T+07:00 | With the browser paired and unmuted, close the reporting tab and wait for unknown, then restore the tab.                                                                                                                                                                          | Recording continues while the check is unknown, and the notice names the Google Meet check and points to Privacy stop. No override is offered. A known mute still pauses ([ADR 042](../decisions/042-default-mute-only.md)).                                           |
| T+09:00 | Windows disables Wi-Fi while capturing. Wait at least five seconds, say `Windows excluded offline`, then restore Wi-Fi. Repeat on Mac in a separate take with Windows idle because the Mac hosts the API.                                                                         | Capture suspends or stops when authorization fails. A terminal stop stays idle when the link returns and requires a new explicit Start. For the short recoverable socket fault run the [controlled reset](../TEST_STRATEGY.md#controlled-attendance-reset) separately. |
| T+11:00 | After saving a full chunk, force-terminate Electron main once per machine using Activity Monitor or Task Manager. Relaunch with the same profile and reopen the meeting.                                                                                                          | Interrupted session appears, intact saved chunks remain and microphone stays idle. Restart again and verify recovery is idempotent.                                                                                                                                    |
| T+13:00 | Choose a removable input and Start. Disconnect it mid-capture. Try the normal explicit device reselect/Start after reconnection.                                                                                                                                                  | Capture loss stops the affected session when the stream ends. Durable chunks remain, no old generation resumes, and a fresh session uses the chosen input.                                                                                                             |
| T+15:00 | One at a time press Stop during native or browser mute; clear it and verify the session stays idle. Start a new session if needed, then withdraw consent while the other laptop is recording. Repeat with the other participant last.                                             | Stop has final precedence. Withdrawal immediately disables this participant and does not affect the other account. Leave withdrawal for the last take because it is terminal for that attendance.                                                                      |
| T+17:00 | Stop and inspect both profiles. Report timing, journal/FLAC integrity, each marker, and separate account/participant scope.                                                                                                                                                       | Numerically valid chunks, expected gaps and checkpoints, distinct account and attendance records for the same meeting, and no audio after confirmed pause/stop/withdrawal boundaries.                                                                                  |

## Record and protect the evidence

Record one outcome per row and operating system. Use **Pass**, **Fail**, **Blocked**, **Skipped** or **Untested** with a concrete observation. Include UTC, git commit, OS build, Electron version, microphone, browser and extension versions, mode, expected and observed state, detection and resume times, and evidence path. Retain only redacted, non-content evidence with the PR. A missing hardware device, consent, browser account, LAN access or Actions run remains visible as a separate result.

Use the private fixture with the inspector on each machine after all take sessions have been closed or recovered. With other meetings present, use a new profile instead of mixing journals. The checker opens SQLite read-only, checks every chunk's sequence, offset, SHA-256 and independently decoded sample count, and records event checkpoints and gaps. It outputs no account IDs or audio. Verify the other account uses its own folder and compare both sets of cue times. Independently listen to the agreed test phrases and confirm excluded markers stayed out. No capture synchronizer or automatic speech scorer is used to assert physical overlap.

```sh
node scripts/acceptance/check-recording.mjs "$profile" --fixture "$private_fixture" --device mac
```

```powershell
node scripts\acceptance\check-recording.mjs $profile --fixture $privateFixture --device windows
```

The Windows inspector needs only the fixture's `origin`, `desktopOrigin`, `meeting.id` and the Windows entry's `device` and `userId`. Transfer that reduced copy to Windows through a private channel. The two-laptop operator can compare per-device own attendance on the server using the normal API on their authenticated sessions. End the meeting and stop the relays when finished. To remove this disposable stack and its volumes, stop the server using the exact test directory created for it:

```sh
node scripts/acceptance/server.mjs stop "$private_parent/server"
```

Keep the shared fixture available while Windows acceptance still needs it. Delete private local test material after the agreed evidence has been collected.

## Windows handoff for Codex

Fetch and check out the pinned commit from the draft PR or operator, then verify `git rev-parse HEAD` matches the MacBook's application revision. Use the existing Windows clone only if clean, or use a detached worktree at the pinned commit. Start Docker Desktop, use Node 24/npm 11, Python 3.12, FFmpeg/ffprobe, x64 in-box .NET Framework compiler and a signed-in Windows desktop. Run:

```powershell
git fetch origin feature/task-2-23-two-laptop-testing
git switch --detach <pinned-commit>
git rev-parse HEAD
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\acceptance\run-windows.ps1 -Local
```

Send the sanitized `report.json` and any failure summary to the Mac operator. Join the Mac's private LAN, start the relay and confirm health from Windows before starting the shared application. Sign in with the disposable Windows member account. Keep the shared server and application revision fixed for the physical run. Execute rows one at a time with the Mac operator and report actual results. Run the Windows package smoke even if the Electron UI smoke runs successfully. Windows should separately verify both Windows Core Audio roles, FFmpeg and journal inspection, physical unplug/crash, and both browsers where available. The Windows host must report actual outcomes before the draft is considered fully accepted.
