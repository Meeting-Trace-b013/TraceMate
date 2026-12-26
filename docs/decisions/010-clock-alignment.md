# ADR 010 · Audio synchronization across participants

**Status** Implemented for Task 3.7 on 2026-12-13. Automated checks pass ([Clock sync (Task 3.7)](../TEST_STRATEGY.md#clock-sync-task-37)). Not Verified: the two-laptop cue test (Task 3.18), macOS, the Windows manual steps and hosted CI have not run. [FR-026](../requirements/SRS.md#fr-026) and [NFR-006](../requirements/SRS.md#nfr-006) apply. The functional source is Features page 5 ("Clock sync … NTP-style throughout recording and interpolates").

## Problem

Local wall clocks can disagree and drift. Arrival order changes with buffering and retries. Before Task 3.7 each laptop dated its first audio sample from its own wall clock with an assumed 100 ms delivery latency ([ADR 022](022-recorder-core.md#chunking-and-timing)). A laptop whose clock was minutes off sent a session start the API refused as `invalid_recording_timing`, and its track could not be placed beside the others.

## Available options

Align by upload time, use estimated server time plus monotonic offsets, or correlate recordings acoustically.

## Decision

Estimated server time plus monotonic media offsets, measured NTP-style against the server throughout recording. Acoustic correlation stays out of scope.

### Clock source

`GET /api/v1/time` returns PostgreSQL `clock_timestamp()`, truncated to the millisecond, as `{ serverTime }` with `Cache-Control: no-store` ([OpenAPI](../api/openapi.yaml), [contract notes](../api/CONTRACT_NOTES.md#server-time)). Recording admission compares session and chunk times with that same function ([ADR 018](018-audio-chunk-intake.md)). Reading the database clock costs one extra round trip inside the measured latency. It avoids assuming that the API process and PostgreSQL share one host clock. They do share one in the local Docker and Task 2.6 deployments, but the guarantee would not survive a managed database or a second host, and nothing in the code would notice. The route needs authentication, reads no body and runs one statement after the session check.

**Protection.** No authenticated read in the API has a per-route rate limiter. The route is consistent with them: it requires a valid session, does constant work and returns a fixed-size body. A desktop sends a burst of six, then one request every 30 seconds while a microphone lease or recording is active. That is about one-thirtieth of the 1-per-second attendance poll the same desktop already sends ([ADR 024](024-recording-lifecycle.md#authorization-renewal-through-a-tunnel)). A burst of eight concurrent requests is tested.

### Sampling

Electron main reads the monotonic clock just before the request (`t0`) and just after the response (`t1`). The server read its clock somewhere between the two, so the server time at the midpoint `(t0 + t1) / 2` is within `(t1 − t0) / 2` of the returned value, plus 1 ms for millisecond truncation. That bound holds whatever the split of the latency between the two directions. Asymmetric latency is not corrected, only bounded. The offset is held as server time minus monotonic time, so a change to the laptop's wall clock cannot move it.

### Schedule

| Event                                                                 | Requests                    | Why                                                                                                                           |
| --------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Microphone lease starts (the meeting room starts the microphone)      | Burst of 6, keep lowest RTT | Six fit in about half a second on a LAN and give a tight first bound before Start. More add little once queueing is gone.     |
| Every 30 s while the lease or a recording is active                   | 1                           | Laptop crystals drift up to about 50 ppm, 1.5 ms per 30 s, far below the RTT bound. It also keeps a sample within each chunk. |
| Resume, system resume, a wall-clock jump of 1 s or more, reconnection | Burst of 3, keep lowest RTT | These are the moments the mapping may have changed.                                                                           |
| Pause                                                                 | 1                           | Ends the stretch with a sample, so interpolation never spans a sleep or network change during the pause.                      |
| After a failed attempt                                                | 1 every 5 s                 | A measured start comes back quickly after an offline start. Failures are logged once per streak.                              |

One request is in flight at a time, with a 2-second timeout. A request asked for during another waits and merges with others (the larger burst wins). The recorder only reads the current estimate, so capture never waits for the network. Sampling stops when the lease or the recording ends.

### Estimate

- **Outliers.** A sample whose RTT exceeds 3 × the median of the last 16 observed RTTs plus 20 ms is dropped. Its bound would still hold but it is loose. All observed RTTs feed the median, so a lasting change in the network becomes the new normal.
- **Interpolation.** The offset is linear between the two neighbouring samples, with the larger of their bounds. Beyond either end the nearest sample is used, and its bound grows by 100 ppm of the distance (6 ms per minute).
- **Sleep.** A system resume starts a new segment, and estimates never cross segments. A monotonic clock may stop while the laptop sleeps (macOS does), so a pre-sleep sample says nothing about post-sleep time. An exchange that straddles a resume is discarded.

### Use

- **First sample (REC-01, 2026-12-26).** Main gives the first sample a range on the monotonic clock. It was heard at the latest when the audio engine processed it, at the earliest 100 ms before that, and never before the capture was enabled, because the stream opens afterwards. The capture worklet reports the audio clock's time with the first batch, and the page sends main the matching wall-clock time. Both processes read the same computer's clock, so its error cancels out. A busy page or main process therefore no longer moves the start. Without a usable reading the batch counts as processed one batch length before it arrived. The estimate is the middle of the range and its bound is half the width, at most 50 ms. Each stretch after a pause is dated the same way.
- **Session start.** Main maps that estimate to server time. The API session opens with that `startedAt`. `clockUncertaintyMs` is the clock bound plus the first sample's bound.
- **Consent and the Host's press (REC-02, 2026-12-26).** The own-attendance read returns `consentGrantedAt`. When the check that authorizes capture arrives, the server's clock has already passed the grant and the press, so nothing captured later can be older than either. The start's range is cut at that floor, plus the monotonic time since then and less the drift allowance. The start is the middle of what is left. The server's rule is unchanged, no audio is discarded, and the true time stays inside the claimed range. If the range lies wholly before the floor, the clock is wrong: the estimate is sent as it is and the server decides.
- **A new consent in the same meeting (REC-02).** The server judges every chunk with the uncertainty of the participant's first session. After a withdrawal and a new grant, the microphone therefore opens only once that uncertainty has passed since the check that showed the grant (about 1 s at most, and usually already over). Audio is prevented, not trimmed.
- **Offline start.** Without a sample, the start comes from the laptop's wall clock with a 1,000 ms clock bound plus the first sample's bound (1,050 ms at most). The 1,000 ms figure is an assumption, not a measurement. While that session is recording, the upload queue waits up to 60 seconds for a measured start before it opens the API session or sends that session's chunks. When a sample arrives first, the recorder replaces the start in the journal (`clock_source` becomes `measured`) and updates the chunks' `captured_at`. The replacement runs in the write queue, so no chunk is written with one start and journaled with another. Held copies on disk are corrected with it. It is refused once the queue has drafted the API session on it, attempted one of its chunks or been told to go on (REC-04). The queue reads the start when it computes a chunk's offset, not earlier. After the wait, or after a restart, the assumed start is used as before.
- **Session end.** The local session's `ended_at` is its start plus the monotonic time since the first sample, so a trailing pause in the manifest is measured on the same clock as the start.
- **Manifest.** Samples are journaled by media offset from the local session's first audio sample: negative for one taken just before it, which informs only the start. The sealed `clockSamples` hold, for each local session, the estimate at its first sample and each later sample, on the API session's timeline after the offset shift ([ADR 027](027-upload-queue.md#manifest-sealing-desktop-manifest-sealing-unassigned)). Since REC-03 (2026-12-26) a session that another follows also ends with the estimate at its last audio, and a session without samples contributes its claimed start and end. A reader interpolates between neighbours, so a correction to one recording window falls in the gap between windows and never moves the audio of an earlier one. Offsets strictly increase. At most 240 are sent (one every 30 s for two hours). A longer recording keeps those first and last samples of each session and the tightest of the others in equal slices. Each entry holds only an offset, a UTC time and a bound.
- **Recovery of a refused start (REC-06, 2026-12-26).** A recording refused because of its start can be given a narrower one inside the range it measured, once the server's own times support it. Its clock samples are offsets from the first sample, so they move with it. Otherwise the manifest would place the audio at the old start ([ADR 027](027-upload-queue.md#recovery-of-refused-recordings-rec-05-to-rec-07-2026-12-26)).
- **Pauses and stretches.** Offsets are media offsets on the monotonic timeline ([ADR 024](024-recording-lifecycle.md#audio-and-timing)), so gaps keep their length and samples taken during a pause still apply.

### Local journal

SQLite schema v7 adds `recording_sessions.clock_source` (`assumed`, `measured`, or NULL for sessions recorded before v7) and the STRICT table `recording_clock_samples` keyed by session and offset: server time, bound and RTT. The migration copies nothing and preserves every row. Samples taken before a session's first audio sample are journaled with it, so a crash before finalization keeps every sample of the audio already saved. A session journals at most 2,000 samples. [Database design](../architecture/DATABASE_DESIGN.md#local-sqlite-journal)

### Privacy and logging

Only times, bounds and RTTs are stored or sent. `[clock-sync]` log lines carry the reason, outcome class, HTTP status, RTT and the wall-clock offset rounded to 10 ms. They never carry the token, origin or account. The renderer receives nothing new.

## Trade-offs

The estimate needs no special hardware and cannot correct asymmetric latency. It only bounds it. The database clock adds one round trip to every sample's RTT, typically under 1 ms locally. Acoustic correlation adds complexity and can fail with isolated headsets.

## Limits and risks

- **Asymmetry.** A path that is slow in one direction only shifts the estimate by up to half the RTT. The bound covers it, so the uncertainty over a tunnel is larger, not wrong.
- **Start near consent.** Resolved by REC-02. The API still refuses a start whose earliest bound falls before the meeting start or the consent grant. Since automatic start ([FR-040](../requirements/SRS.md#fr-040)) a late joiner reached that edge, because joining a recording meeting creates the grant moments before capture. The desktop no longer claims a range it knows is impossible (see [Use](#use)). A server that does not send `consentGrantedAt` leaves only the Host's press as the floor.
- **Bound of the manifest samples.** A sample's bound covers the clock only. Audio can be off by up to the first sample's bound as well, at most 50 ms. The session's `clockUncertaintyMs` includes it.
- **Chunk end.** The API admits a chunk only if its estimated end is not after the server's current time, with no allowance for the bound. A chunk uploaded within its bound of capture can still be refused. The five-attempt retry of ADR 027 covers that edge case. A chunk that ends after the meeting end never passes on retry. Since FIX-03, the desktop cuts its final audio at the meeting end minus this bound ([ADR 024](024-recording-lifecycle.md#meeting-end-and-the-final-chunk-fix-03)).
- **Sleep while recording.** A sleep stops capture with an audio gap ([ADR 022](022-recorder-core.md#stopping-and-failure)). A sleep while paused is bounded by the Pause sample and the post-resume burst.
- **Drift model.** 100 ppm is an assumption. The two-laptop run (Task 3.18) measures start and end cue skew, drift and the effect of network jitter, and chooses a tolerance from trials. Uncertain timing will be flagged in review, and input timing is kept for diagnosis.
- **Consumed by the timeline.** The worker API passes sealed `clockSamples` through unchanged ([worker API](../api/WORKER_API.md)). The speech worker timeline (Task 3.13) interpolates them exactly as above to put each transcript line on server time with its bound ([ADR 009](009-speaker-overlap.md#implementation-tasks-313-and-314)). Since Task 3.11 it runs as the `synchronizing` stage of a job ([ADR 036](036-worker-job-loop.md)).
