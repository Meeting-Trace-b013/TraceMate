# Documentation change history

## 0.11.0 · 2026-12-13 · Desktop manifest sealing (unassigned)

The desktop upload queue now seals each participant's recording manifest after the meeting ends, so a recording made on a real laptop can become complete and eligible for Finalize. Recorded it in [ADR 027](decisions/027-upload-queue.md#manifest-sealing-desktop-manifest-sealing-unassigned), which also adds the `409 outside_recording_manifest` row to its response table and local schema v6 and marks proposal 4 implemented. Updated [ADR 030](decisions/030-processing-jobs.md#sealing-ownership-adr-027-adr-029), [ADR 029](decisions/029-leader-live-status.md), the database and architecture documents, README, the SRS delivery note, traceability (new section; FR-010, FR-011 and FR-022 evidence), thesis chapters 5 and 6 and the [test strategy](TEST_STRATEGY.md#desktop-manifest-sealing-unassigned). Requirement wording, the server API and the contract are unchanged. Corrected a claim in ADR 030 from Task 3.4: a decline stored while offline is cleared by a later agreement that returns a new consent record. Status is Implemented, not Verified: two laptops, macOS and hosted CI have not run, and the gap kind mapping, sealing after the upload window closed and what a refused manifest blocks need team approval. A 403 or 404 refusal blocks the seal and the upload session; any other permanent refusal blocks only the seal.

## 0.10.0 · 2026-12-12 · Task 3.4 partial uploads: finalize with missing recordings

The team leader decided that the owner or leader can finalize a meeting while some recordings are missing. Recorded it as D9 in [ADR 030](decisions/030-processing-jobs.md#partial-finalize-task-34), which replaces D8, and updated [ADR 005](decisions/005-upload-coverage.md) and the [decision register](decisions/README.md). The Finalize request takes an optional `omitParticipantIds` list; only an expected participant who is missing or incomplete can be named, every other gap still blocks, at least one complete recording must remain, and the job records `partial` coverage with one omission per left-out session. Added `409 invalid_omission` and `409 no_recordings_to_process`, the `ProcessingRequest` schema and the omission reason `participant_omitted` to the [OpenAPI draft](api/openapi.yaml), shared types and [contract notes](api/CONTRACT_NOTES.md#processing-jobs-and-finalize). **`participant_omitted` is a contract change that needs team approval**, as do the other details marked proposed in the ADR. Changed [FR-011](requirements/SRS.md#fr-011) and [FR-012](requirements/SRS.md#fr-012) wording and acceptance coverage (minor version), added the Task 3.4 traceability section, updated the worker API note, database design, system architecture, AGENTS.md, the scripts README (`--leave-missing`), thesis chapters 5 and 6 and the [test strategy](TEST_STRATEGY.md#partial-finalize-task-34). No migration, no change to the worker API contract or the audio read, and no desktop change. Status: Implemented, not Verified; hosted CI, two laptops, macOS, a desktop screen and real workers have not run. After review, the empty-list path again applies the earlier `eligibleForFinalization` check, two tests were added, and ADR 030 records the leader's decisions: a later-withdrawn participant stays named in the omissions (a proposal, to be revisited with ADR 007), members and reviewers reading left-out entries is accepted for now as an open privacy follow-up, and recordings stranded by accepting the consent notice again are an open issue for the Task 3.18 test.

## 2026-12-12 · FE-02 desktop design foundations

Documented the semantic tokens, React primitives and development-only showcase, with Electron captures and accessibility checks. This adds a renderer presentation layer and leaves the product requirements and API and IPC contracts unchanged. [Design system](design/DESIGN_SYSTEM.md) · [Verification](design/FE-02-VERIFICATION.md)

## 0.9.3 · 2026-12-12 · FE-01.1 frontend privacy and UI foundations

Preserved the FE-01 baseline and recorded renderer regression and macOS Electron evidence for session isolation, recording consent and compact layout. Updated the contributor workflow, desktop architecture, session decision, traceability and thesis implementation notes. Requirement scope and API and IPC contracts are unchanged. [FE-01.1 evidence](design/FE-01-AUDIT.md#fe-011--fix-verification)

## 0.9.2 · 2026-12-12 · Task 3.2 part 3 checked audio read

Extended [ADR 030](decisions/030-processing-jobs.md) and the [worker API contract](api/WORKER_API.md) with the checked audio read: a worker-only route that sends one frozen chunk after it checks the worker token, the lease and fencing token, that the chunk is in the job's frozen inputs, the participant's current consent and the session's quarantine, and the stored length and SHA-256 against the receipt. Consent is checked again just before the first byte. A withdrawn participant gets 409 `consent_withdrawn` and the job keeps running, a damaged or missing file gets 503 and keeps its receipt, and a separate read limit (`WORKER_API_READ_SLOTS`, proposed default 4) never uses the upload slots. A lock or statement timeout inside the read answers 503 `processing_unavailable` with `Retry-After`, and every worker answer says `no-store`. The decision record states the residual window, where a withdrawal that commits right after the last check still lets one chunk through, and the rule that workers keep temporary audio only in a private scratch directory and delete it when the job ends. Replaced the sentence in [ADR 018](decisions/018-audio-chunk-intake.md) and the [contract notes](api/CONTRACT_NOTES.md) that said no audio read route exists: the public API still has none, and quarantined audio stays on disk but no job can read it. Updated the [deployment guide](development/DEPLOYMENT.md), the SRS and traceability baseline (0.9.2, no change to requirement scope), the architecture overview and system architecture, the database design note, the thesis implementation and evaluation chapters, and the [test strategy](TEST_STRATEGY.md#checked-audio-read-task-32-part-3) with the automated suite, a mutation check, manual PowerShell steps and one end-to-end walkthrough that chains the manual steps of all three parts. Verified against a development fake worker only; no real worker has run and hosted CI has not run.

## 0.9.1 · 2026-12-11 · Task 3.2 part 2 private worker API, leases and reruns

Extended [ADR 030](decisions/030-processing-jobs.md) with the part 2 design and added the [worker API contract](api/WORKER_API.md). Workers reach the API only through a second, private listener that exists only when `WORKER_API_TOKEN` has at least 32 characters, is never published by Docker and is never reached through the tunnel. A claim gives a lease and a fencing token that every later call must present, so a late or duplicate worker cannot write. A lease that expires requeues the job with its progress and checkpoints, or fails it with `max_attempts_exceeded` after the last attempt. A failure that a worker reports is final and is never retried by the server. Added the three rerun modes, a rule that `from_start` is refused after a withdrawal since the freeze, the three public job fields `previousJobId`, `rerunMode` and `supersededAt`, and a function that lists withdrawals since the freeze for the publishing routes of Task 3.11. Corrected [ADR 027](decisions/027-upload-queue.md) and [ADR 029](decisions/029-leader-live-status.md) about who seals a manifest: the server side belongs to Task 3.2, and the desktop side is an unassigned desktop task whose upload queue must treat `409 outside_recording_manifest` as not retryable. Updated the [OpenAPI draft](api/openapi.yaml), [contract notes](api/CONTRACT_NOTES.md), [database design](architecture/DATABASE_DESIGN.md), [system architecture](architecture/SYSTEM_ARCHITECTURE.md), [overview](architecture/overview.md), [deployment guide](development/DEPLOYMENT.md), [README](../README.md), [AGENTS.md](../AGENTS.md) (the Redis wording and the implemented routes), the worker READMEs (links only), [SRS](requirements/SRS.md), [traceability matrix](requirements/TRACEABILITY.md), thesis chapters 4 to 6 and the [test strategy](TEST_STRATEGY.md#private-worker-api-leases-and-reruns-task-32-part-2). Evidence is limited to automated tests and manual steps with a development fake worker. No real transcription, extraction or summary exists yet, and no run used a desktop, two laptops, macOS or hosted CI. The lease, attempt, progress-weight, checkpoint-size and rerun numbers and rules are proposals awaiting team approval. Patch version: no requirement changed.

## 0.9.0 · 2026-12-11 · Task 3.2 part 1 processing jobs, Finalize and job reads

Recorded the processing job design in the new [ADR 030](decisions/030-processing-jobs.md): PostgreSQL as the only job queue with leased claims, workers that reach only a private worker API, the audio read through the API only, text derived before a withdrawal kept, the provider-consent rule (no real participant data to a third-party provider until the notice names it, with the Task 3.11 follow-up text), and partial finalize left to Task 3.4. Part 1 implements migration 0007, manifest sealing, the coverage read, Finalize & process and the job reads. Proposed and awaiting team approval: excluding a participant whose consent is withdrawn at Finalize, capture gaps not blocking completeness, the three-second lock timeout with 503 and `Retry-After`, and the response shapes. Replaced the wording that said Redis coordinates jobs in the SRS, the overview, the system architecture, the database design, the deployment guide, AGENTS.md, the README, ADR 013, the thesis system design and the Compose comment. The Redis service itself is unchanged. Added the three capabilities to the [ADR 014](decisions/014-project-authorization.md) table, marked six operations implemented in the OpenAPI draft and added the latest-job route and the `ProcessingBlocked` body, updated the contract notes, set FR-011 to Implemented (API, not Verified) and recorded the job record for FR-012 and the groundwork for NFR-005 in the traceability matrix, and added the test evidence and PowerShell steps to the test strategy, a thesis implementation paragraph and a note on `scripts/dev/seed-meeting.mjs`. Raised the requirements baseline and the thesis collection to 0.9.0. `npm run test:db` now runs one file at a time, and the test strategy and development README say so. Parts 2 and 3 (worker API, leases, resume, reruns and the audio read) remain planned.

## 0.8.0 · 2026-12-11 · Task 3.9 pause reason in the leader live status panel

Recorded the pause reason on the leader's panel in [ADR 029](decisions/029-leader-live-status.md#pause-reason-task-39): the label, summary word and hint for each `PauseReason`, a reason shown only next to Paused, "Other reason" for a well-formed code the desktop does not know, the summary breakdown without empty reasons and the wrapping recorder cell. Noted under [ADR 028](decisions/028-recorder-presence.md) proposal 1 that the `permission_lost` wording also covers `authorization_unavailable`. Added the Task 3.9 traceability section and FR-019 evidence (Implemented, not Verified), the Windows pause reason run in the [test strategy](TEST_STRATEGY.md#pause-reasons-task-39), demo step 2 and the chapter 5 paragraph. No API, contract or migration changed.

## 0.7.0 · 2026-12-11 · Task 3.8 leader live status panel and richer upload status

Recorded the owner's and leader's Live status view and the participant's richer upload panel in [ADR 029](decisions/029-leader-live-status.md): the five-second poll of the existing participant list in Electron main with one request in flight, a three-second timeout, every page read before the table changes, the stop conditions and the stale state; the server-decided No signal passed through; Paused shown without its reason until Task 3.9; the heartbeat-based waiting total labelled as not final; and the upload panel's times, next steps and All uploaded state with the new `lastUploadedAt` field. Added the required `displayName` on `MeetingParticipant` to the [OpenAPI draft](api/openapi.yaml) and [contract notes](api/CONTRACT_NOTES.md#recorder-presence), marked as a contract change that needs team approval. Updated [FR-019](requirements/SRS.md#fr-019), [FR-010](requirements/SRS.md#fr-010), [NFR-001](requirements/SRS.md#nfr-001) and [NFR-003](requirements/SRS.md#nfr-003) evidence in the [traceability matrix](requirements/TRACEABILITY.md#task-38--leader-live-status-panel-and-richer-upload-status), the SRS delivery note, [ADR 027](decisions/027-upload-queue.md), [ADR 028](decisions/028-recorder-presence.md), the [system design](architecture/SYSTEM_ARCHITECTURE.md#desktop-responsibilities), [demo story](DEMO_STORY.md) step 2, and thesis chapters [5](thesis/05-implementation.md) and [6](thesis/06-evaluation.md). Added the [Leader live status panel (Task 3.8)](TEST_STRATEGY.md#leader-live-status-panel-task-38) checks, manual Windows steps and run record. Evidence: automated tests and one Windows run of the built app against synthetic heartbeats. Status: Implemented, not Verified; the two-laptop run, macOS, a screen reader and hosted CI are pending. Approval: the `displayName` field and ADR 028 proposal 3 await the team.

## 0.6.0 · 2026-12-11 · Task 3.3 live recorder presence

Recorded the recorder heartbeat and the derived no-signal state in [ADR 028](decisions/028-recorder-presence.md): the 5 s report interval and 20 s no-signal limit as shared constants, exactly 20 s still live, the one-row-per-participant upsert that ignores an older report by server receive time, the error codes of the own-presence route, the `presence.reportOwn` capability, `recorderPresence` on the attendance and participant reads (leader and owner see everyone, a member sees only their own), and the desktop reporter in the main process (one request in flight, 3 s timeout, no queue, stops on Stop, sign-out, leaving the meeting and quit, a best-effort final idle report on a user Stop). Added migration 0006. Updated [FR-019](requirements/SRS.md#fr-019) and the evidence for NFR-003 in the [traceability matrix](requirements/TRACEABILITY.md#task-33--live-recorder-presence), the SRS delivery sentence, the [OpenAPI draft and contract notes](api/CONTRACT_NOTES.md#recorder-presence), the [database](architecture/DATABASE_DESIGN.md) and [architecture](architecture/SYSTEM_ARCHITECTURE.md) text, ADR 005, 014 and the decision register, the thesis implementation and evaluation chapters, the demo story and the READMEs. Added the [automated checks and manual Windows steps](TEST_STRATEGY.md#recorder-presence-task-33). FR-019 is Implemented, not Verified: the API is exercised against disposable PostgreSQL and the reporter with fake timers and the real recorder, but there is no leader screen yet (Task 3.8), no two-laptop run and no macOS run. The maintainer reported that the desktop table of step 6 matched on one Windows laptop with the real recorder. Hosted CI is unconfirmed. The local-authorization lease of [ADR 024](decisions/024-recording-lifecycle.md) still stops recording when the network is lost for more than a few seconds, so a long network cut ends in NO SIGNAL after the recording stops. Recording coverage and finalization routes remain proposals.

## 0.5.0 · 2026-12-10 · Task 3.6 upload queue with retry and resume

Recorded the desktop upload queue in [ADR 027](decisions/027-upload-queue.md): per-chunk upload as soon as a chunk is saved, verification against the journal before every send, the API session opening and sequence mapping, the response classes and backoff, consent and withdrawal precedence (including an offline withdrawal that reaches the server before any further upload), resume after restart and crash without duplicates, and the schema v5 journal tables. Updated [FR-008](requirements/SRS.md#fr-008), [FR-010](requirements/SRS.md#fr-010), [NFR-001](requirements/SRS.md#nfr-001) and [NFR-004](requirements/SRS.md#nfr-004) in the [traceability matrix](requirements/TRACEABILITY.md#task-36--upload-queue-with-retry-and-resume-after-restart) and the delivery sentence in the SRS. Added the [automated checks, the real-API run and the manual Windows steps](TEST_STRATEGY.md#upload-queue-task-36), the [database](architecture/DATABASE_DESIGN.md#local-sqlite-journal) and [architecture](architecture/SYSTEM_ARCHITECTURE.md#desktop-responsibilities) text, the ADR 004 and 022 hand-offs and the thesis implementation and evaluation chapters. Evidence is local: hosted CI did not run because Actions minutes were exhausted. Implemented and locally verified on Windows. Not verified on macOS, in the two-laptop run (Task 3.18), through a stable tunnel or with a screen reader. The server-contract needs (current consent record, late-upload sessions, finding an open session, finalization) are proposals awaiting team approval. Local cleanup after confirmed upload, Tasks 3.3, 3.4, 3.7, 3.8, 3.9 and 3.10 remain open.

## 0.4.0 · 2026-12-10 · Task 2.23 cumulative two-laptop acceptance

Added the Phase 2 implementation and verification matrix, local platform runners, a disposable shared meeting, and a physical protocol for both laptops. The protocol extends acceptance evidence for FR-008, FR-009, FR-021 through FR-025 and NFR-001 while distinguishing standalone stages from production integration. Physical acceptance remains pending until both operating systems report results at the shared revision. [Protocol and Windows handoff](development/TWO_LAPTOP_ACCEPTANCE.md)

## 0.3.2 · 2026-12-10 · Task 2.15 browser extension prototype

Recorded the Google Meet browser extension prototype and its loopback link in [ADR 026](decisions/026-browser-extension-link.md): the comparison with Native Messaging, the link checks, the token, how the extension reads Meet, the desktop semantics for missing or silent reports, the measured results, the rules that need team approval and the Task 3.10 hand-off. Set the four Google Meet cells in [ADR 002](decisions/002-mute-observations.md#required-platform-coverage) to Implemented, not Verified, and noted the browser check in ADR 003. Added the Task 2.15 traceability section and evidence for FR-023, FR-025, NFR-001 and NFR-003, the automated checks, the Windows live run against a local Meet-structured page and the live Meet acceptance steps in the test strategy, the visual evidence, and the extension in the SRS client summary, architecture, implementation and evaluation chapters, design system and README. Requirement wording and delivery statuses are unchanged. The entry points move from 0.3.0, which 0.3.1 did not update. A live Google Meet call, macOS, a screen reader and hosted CI remain pending. [Traceability](requirements/TRACEABILITY.md#task-215--browser-extension-prototype-google-meet) · [Test strategy](TEST_STRATEGY.md#browser-extension-task-215)

## 0.3.1 · 2026-12-09 · Task 2.14 unknown mute notice and override

Recorded the unknown-state notice and the Strict participant override in [ADR 025](decisions/025-unknown-mute-notice.md): scope, end conditions, startup "checking" grace period, the schema v4 local override journal and the sender- and session-validated override channel. Default discloses unknown but allowed checks. Listed the rules that still need team approval, including the Features wording "Strict policy (default)" against the SRS mode names, the grace period and server-side audit. Added the Task 2.14 traceability section and evidence for FR-022, FR-024, FR-025 and NFR-001, the automated and manual checks and the local-verification method used while hosted CI is unavailable, and updated the local journal design and implementation chapter. Requirement wording and delivery statuses are unchanged. Task 2.15, macOS and Windows hands-on runs, screen-reader testing and real conferencing apps remain pending. [Traceability](requirements/TRACEABILITY.md#task-214--unknown-mute-notice-and-override) · [Test strategy](TEST_STRATEGY.md#unknown-mute-notice-and-override-task-214)

## 0.3.0 · 2026-12-09 · Task 2.13.3 cross-platform system microphone acceptance

Documented how the macOS and Windows helpers classify OS mute and exact zero input volume, and recorded the native property evidence, cross-platform regressions, ASAR checks and physical acceptance protocol. Updated the evidence for FR-008, FR-009, FR-021 through FR-025 and NFR-001. Requirement wording and delivery statuses remain at the current baseline. Physical recording acceptance on macOS and Windows is pending. [ADR 002](decisions/002-mute-observations.md#cross-platform-interpretation-task-2133) · [Test strategy](TEST_STRATEGY.md#cross-platform-system-mute-acceptance-task-2133)

## 0.2.28 · 2026-12-09 · Task 2.13.2 Windows system microphone mute

Recorded the Windows Core Audio adapter in ADR 002: the in-box C# compiler delivery and the alternatives considered, Chromium's console and communications alias mapping with pinned source links, endpoint binding and invalidation, and the decision to report a Windows master volume of 0 as muted while the macOS input-volume check stays open for Task 2.13.3. Set the 2.13.2 row to implemented for supported default inputs. Extended ADR 003, ADR 024, the architecture, the SRS client summary and the thesis implementation and evaluation chapters. Added FR-023, FR-024 and FR-025 evidence without changing their status: FR-023 and FR-025 stay planned until the conferencing, browser and physical acceptance evidence exists. Added the Windows property probe and detector latency from one laptop, the simulated, real-helper and package checks, and a pending physical acceptance procedure. Added the Windows build prerequisite to the README. [ADR 002](decisions/002-mute-observations.md#windows-core-audio-detector) and [test strategy](TEST_STRATEGY.md#windows-system-mute-task-2132)

## 0.2.27 · 2026-12-09 · Task 2.13.1 macOS system microphone mute

Recorded the approved system-mute task split into macOS, Windows, and cross-platform acceptance. Added partial FR-023 delivery evidence for the macOS default input, and simulated FR-024 recorder and authorization checks. Documented independent gain and mute measurements, unsupported and unmapped inputs, the packaged helper check and physical acceptance steps. Full platform acceptance remains open. [ADR 002](decisions/002-mute-observations.md#system-microphone-detection-task-213) and [test strategy](TEST_STRATEGY.md#macos-system-mute-task-2131)

## 0.2.26 · 2026-12-09 · Task 2.11 macOS physical microphone acceptance

Recorded the macOS physical microphone results for `2724e0e`, including Quick Tunnel stability, manual Pause/Resume, successful single-reset recovery, SQLite integrity and terminal retry exhaustion. Extended the acceptance evidence for FR-009, FR-021, FR-022 and FR-024. Task 2.11 remains implemented with cross-platform and hosted verification pending, and the original Cloudflare failure remains unresolved. [Mac hardware acceptance](TEST_STRATEGY.md#macos-physical-microphone-acceptance) and [PR #37](https://github.com/Meeting-Trace-b013/TraceMate/pull/37)

## 0.2.25 · 2026-12-09 · Task 2.11 transient authorization recovery

Recorded the 57 ms transport failure, the available connector evidence and the isolated connection-pooling comparison. Documented the approved audio suspension and retry rule for FR-008, FR-009, FR-022 and FR-024, the sanitized transport diagnostics, reconnecting state, SQLite v3 journal migration and acceptance checks. The API and shared wire contracts are unaffected. [ADR 024](decisions/024-recording-lifecycle.md#transient-verification-recovery) and [retest evidence](TEST_STRATEGY.md#quick-tunnel-authorization-retest)

## 0.2.24 · 2026-12-09 · Task 2.11 authorization follow-up

Documented the reproduced renewal scheduling defect, sanitized diagnostics, fresh Resume verification and Quick Tunnel retest for FR-008, FR-009 and FR-024. Recorded the existing macOS acceptance report and the live and controlled comparison. The original tunnel stops remain undiagnosed. Authorization deadlines and fail-closed policy are unchanged. [ADR 024](decisions/024-recording-lifecycle.md#authorization-renewal-through-a-tunnel) and [retest and evidence](TEST_STRATEGY.md#quick-tunnel-authorization-retest)

## 0.2.23 · 2026-12-09 · Task 2.11 recording lifecycle

Recorded manual Pause, Resume and Stop, Smart Mute integration, separate captured and elapsed time, the v2 SQLite migration and interrupted-session recovery. Updated evidence for FR-008, FR-009, FR-021, FR-022, FR-024 and NFR-001. [ADR 024](decisions/024-recording-lifecycle.md) and [acceptance procedure](TEST_STRATEGY.md#recording-lifecycle-manual-check)

## 0.2.22 · 2026-12-09 · Task 2.10 macOS hardware evidence

Recorded the FR-022 macOS hardware results for SQLite integrity, physical microphone capture and FLAC persistence across restarts, including after forced termination. Recorded the observed authorization safety stop with its cause undetermined and listed the unverified acceptance checks. [Manual acceptance results](TEST_STRATEGY.md#task-210-manual-acceptance-results) and [PR #35](https://github.com/Meeting-Trace-b013/TraceMate/pull/35)

## 0.2.21 · 2026-12-08 · Task 2.10 local recording persistence

Recorded SQLite session and chunk journaling, scoped FLAC storage, and integrity checks for FR-022. Updated the desktop architecture, database layout, thesis and acceptance procedures. ADR 023 is proposed for review. Hardware verification and the remaining FR-022 recovery and event work are pending. [ADR 023](decisions/023-recording-persistence.md) and [traceability](requirements/TRACEABILITY.md#task-210--local-database-and-recording-persistence)

## 0.2.20 · 2026-12-08 · Separate development and secure staging deployment

Added a separate Docker project and configuration for the disposable Quick Tunnel. Secure staging remains the default and retains the named-tunnel Access checks and encrypted nightly backups. Added an isolation check in the deployment workflow and documented teammate setup with separate desktop profiles. Named-host acceptance remains pending. [Deployment guide](development/DEPLOYMENT.md) · [ADR 019](decisions/019-leader-hosted-deployment.md)

## 0.2.19 · 2026-12-08 · Task 2.6 deployment completion

Recorded encrypted nightly backups and the isolated restore workflow, covering FR-037 delivery and part of NFR-007 verification. Added Cloudflare Access setup and fail-closed named-tunnel checks. Live named-host acceptance and production deletion and expiry policy remain open. The functional requirements and database schema are unchanged. [Deployment guide](development/DEPLOYMENT.md) · [ADR 019](decisions/019-leader-hosted-deployment.md) · [Test strategy](TEST_STRATEGY.md#server-deployment-verification)

## 0.2.18 · 2026-12-08 · Desktop recording consent and reliability

Updated the desktop workflow and its verification evidence for FR-006 through FR-009 and FR-021. Added a read-only own-attendance API, fail-closed microphone authorization, cleanup on Stop, delivery and gap errors, and separate capture and elapsed durations. The approved functional requirements and database schema are unchanged. The [corrective checks](TEST_STRATEGY.md#desktop-recording-corrective-checks) describe pending physical-device verification. [ADR 022](decisions/022-recorder-core.md)

## 0.2.17 · 2026-12-08 · Task 2.9 recorder core

Added proposed ADR 022 for the recorder core: capture constraints, AudioWorklet resampling, the in-house FLAC encoder, 10-second contiguous chunks, the first-sample estimate, atomic private storage, the consent gate and stop reasons. ADR 016 now points to it for capture constraints. FR-021 gains desktop encoder and recorder evidence and stays Implemented. FR-009 gains Start, Stop and device-loss evidence and stays Planned until Pause, Resume and Open folder land. FR-006 and NFR-001 gain the join-screen picker and recorder IPC evidence. Updated the SRS client and delivery bullets, the system architecture capture section, the architecture overview, the local storage section of the database design, the implementation chapter, the README and `.env.example`. Added recorder automated checks and a recorder manual hardware check to the test strategy. The README's duplicated test paragraph is merged. ADR 016 records that renderer checks ignore the case of a Windows drive letter. A partial Windows 10 hardware check passed with synthetic API data. The headset unplug and spoken-marker steps and macOS verification are pending. [ADR 022](decisions/022-recorder-core.md) and [traceability](requirements/TRACEABILITY.md#task-29--recorder-core)

## Repository workflow · 2026-12-07 · Desktop design foundation

Added the desktop design system, repository skills for Codex and Claude Code, screenshot review workflow and a macOS baseline with prioritized follow-up. ADR 021 is proposed for human review. Product requirements and their delivery status are unchanged. [ADR 021](decisions/021-desktop-design-foundation.md) and [desktop baseline](design/AUDIT.md)

## 0.2.16 · 2026-12-07 · Task 2.12 mute-detector interface and manual pause

Recorded the Smart Mute detector interface in ADR 002 and the implemented policy evaluation, initial state and resume timing in ADR 003. Listed four proposed rules for team approval: unknown non-conferencing checks in Default, stale observations, conflicting observations and mode switching. FR-024 is Implemented. FR-023 and FR-025 gain interface evidence and stay Planned until platform detectors land. NFR-001 gains the policy IPC tests. Updated the architecture Smart Mute section, the implementation chapter and the test strategy. [ADR 003](decisions/003-unknown-mute.md#policy-evaluation-task-212) and [traceability](requirements/TRACEABILITY.md#task-212--mute-detector-interface-and-manual-pause)

## 0.2.15 · 2026-12-07 · Task 2.21 extraction follow-up

Recorded in ADR 020 that Gemini 2.0 Flash is no longer offered and that a new key received 404 for 2.5 Flash, so the chain adds Google's current Flash aliases and records the model that answered. Recorded the Gemini free-tier privacy decision still needed before real transcripts (NFR-003) and the prompt version `tm-extract-3`. [ADR 020](decisions/020-extraction-stage.md)

## 0.2.14 · 2026-12-07 · Tasks 2.21 and 2.22 extraction prototype and code checks

Added the extraction worker guide and ADR 020: model chain, evidence-line prompt, code checks for evidence, owners and deadlines, same-owner merging and extraction scoring against the Task 2.20 labels. Added worker evidence to FR-014, FR-029 and NFR-006, which keep their delivery status until review, board suggestions and model results land. Added the extraction matching rule to the test strategy and the evaluation chapter and an extraction account to the implementation chapter. [ADR 020](decisions/020-extraction-stage.md) and [traceability](requirements/TRACEABILITY.md#task-221--extraction-prototype)

## 0.2.13 · 2026-12-07 · Task 2.17 speech benchmark runner

Recorded the benchmark protocol and shortlisted configurations in the evaluation chapter, the test strategy and the speech worker guide. NFR-006 gains the benchmark runner and speed measurement. Results remain pending until the labelled references are complete. [Traceability](requirements/TRACEABILITY.md#task-217--speech-model-benchmark)

## Repository workflow · 2026-12-06 · CI usage reduction

Documented the path-selected CI jobs, the single pull request run per commit, cancellation of superseded runs, the manual full cross-platform workflow and the release-source check. Required local checks before pull requests and Windows and macOS evidence for microphone capture, Smart Mute, native integrations and packaging. [Test strategy](TEST_STRATEGY.md#continuous-verification) and [Git workflow](development/GIT_WORKFLOW.md)

## 0.2.12 · 2026-12-07 · Task 2.6 server deployment

Added the Docker deployment and Cloudflare Tunnel guide and ADR 019. Recorded the Compose profiles, volumes, security decisions, CI evidence and what is not verified or not built (second device, stable tunnel, rate limits, backups, desktop address field). [Deployment guide](development/DEPLOYMENT.md), [ADR 019](decisions/019-leader-hosted-deployment.md) and [traceability](requirements/TRACEABILITY.md#task-26--server-deployment-and-remote-access)

## 0.2.11 · 2026-12-06 · Task 2.5 audio chunk intake

- Document server-side recording ownership, FLAC validation, upload receipts, retry behavior and the post-meeting cutoff.
- Record the persistent volume identity, migration and Task 2.6 handoff. Cover synchronous withdrawal, decoder environment isolation, and upload admission and deadlines. Permanent deletion and backup handling remain open.

## 0.2.10 · 2026-12-06 · Task 2.7 sign-in, projects, meetings and consent screens

Recorded the desktop sign-in, registration, sign-out, project list with roles, meeting list and join screen with the recording notice and an explicit agree or decline. Recorded that main holds the session token and validates senders, arguments and responses. Added proposed ADR 017 for session storage. Added desktop evidence to FR-003, FR-006, FR-007, FR-008, NFR-001 and NFR-002, which stay Implemented. Added the manual sign-in and join check to the test strategy. The Electron window walkthrough has not been run. [ADR 017](decisions/017-desktop-sessions.md) and [traceability](requirements/TRACEABILITY.md#task-27--sign-in-projects-meetings-and-consent-screens)

## 0.2.9 · 2026-12-06 · Task 2.8 microphone picker, level meter and timer

Recorded the desktop microphone picker, live level meter, digital-silence value and recorded-time timer. Recorded that microphone access is no longer blanket-denied: main grants only audio-only requests from the app renderer, prompts on macOS and reports Windows privacy blocks. Added proposed ADR 016. Added desktop microphone-choice evidence to FR-006, which stays Implemented. Added level, timer and macOS permission evidence to FR-009 and FR-038, which stay Planned until recorder controls and Accessibility land. Updated the NFR-001 evidence. Added the manual microphone check to the test strategy and a Task 2.8 account to the implementation chapter. [ADR 016](decisions/016-microphone-access.md) and [traceability](requirements/TRACEABILITY.md#task-28--microphone-picker-level-meter-and-timer)

## 0.2.8 · 2026-12-06 · Task 2.4 review fixes

Recorded signed, scoped meeting and attendance pagination and matching schema and HTTP rules for meeting scheduling. [ADR 015](decisions/015-meetings-and-consent.md) and [traceability](requirements/TRACEABILITY.md)

## 0.2.7 · 2026-12-06 · Task 2.4 meetings and consent

Documented the implemented meeting lifecycle, attendance, notice versioning and consent decisions. Recorded PostgreSQL and live API evidence for the server portions of FR-005–008 and NFR-002. Desktop capture and upload enforcement await later verification. [ADR 015](decisions/015-meetings-and-consent.md) and [traceability](requirements/TRACEABILITY.md)

## 0.2.6 · 2026-12-06 · Task 2.3 review fixes

Recorded the original PR's passing CI evidence and the follow-up live HTTP regressions for canonical UUID retries, well-formed vocabulary and authorization before request parsing. Aligned the project contract, persistence notes and thesis implementation chapter. [Traceability](requirements/TRACEABILITY.md#task-23--projects-members-and-four-roles) and [ADR 014](decisions/014-project-authorization.md)

## Repository workflow · 2026-12-06 · Checklist sync

Documented the GitHub merge trigger, Google Sheets setup, recovery and verification for the team checklist. [Git workflow](development/GIT_WORKFLOW.md#sync-the-shared-task-checklist) and [test strategy](TEST_STRATEGY.md#continuous-verification)

## 0.2.5 · 2026-12-06 · Task 2.3 projects, members and roles

Recorded the implemented project, membership and settings API, the project-scoped authorization check and the ownership rules enforced by PostgreSQL. Moved FR-004, FR-018 and NFR-002 to Implemented for these routes. Added ADR 014 and left ownership transfer and member removal open. [ADR 014](decisions/014-project-authorization.md) and [traceability](requirements/TRACEABILITY.md)

## 0.2.4 · 2026-12-06 · Task 2.19 speech stage

Added ADR 013 for the speech stage and engine interface. FR-027 is now Implemented with synthetic and scripted-engine evidence. Real-model runs and the duplicate-pickup guard remain pending. FR-018 records the worker's language modes and vocabulary while project configuration remains Planned. Updated the implementation chapter and test strategy. [ADR 013](decisions/013-speech-stage.md) and [traceability](requirements/TRACEABILITY.md)

## 0.2.3 · 2026-12-05 · Task 2.16 speech evaluation toolkit

Recorded the speech labelling rules, the `tm-norm-1` normalization and the scoring method in the test strategy and the evaluation chapter. NFR-006 is now Implemented for its speech-measurement tool. Model benchmarks and other evaluation remain pending. The implementation chapter describes the speech worker package. [Speech worker](../services/speech-worker/README.md) and [traceability](requirements/TRACEABILITY.md)

## 0.2.2 · 2026-12-05 · Task 2.2 accounts and authentication

Recorded the implemented account API, revocable 24-hour JWT sessions, bcrypt credentials, and the server administrator reset procedure. Preserved FR-003 and FR-038 and recorded their verified portions without advancing project or platform permissions. [ADR 012](decisions/012-account-sessions.md) and [traceability](requirements/TRACEABILITY.md)

## 0.2.1 · 2026-12-05 · Task 2.1 PostgreSQL foundation

Documented the selected Drizzle and node-postgres approach, the first users migration and the PostgreSQL test workflow. The traceability matrix records the storage foundation for FR-003, which remains Planned. The implementation chapter records the database integration scope. [ADR 011](decisions/011-postgresql-persistence.md) and [integration suite](../apps/api/tests/database.integration.ts)

## 0.2.0 · 2026-12-05 · Approved Features alignment

Tracked the November 30 Features specification and aligned the SRS, architecture, decision register, API draft, demo, test strategy and thesis. Preserved the original 24 requirement IDs and added 22 covering the wider product. ADRs 002–007 record accepted functional requirements with source evidence and preserve open implementation choices. ADRs 008–010 remain proposed.

The draft API specifies the required FLAC track, mute and presence states, four roles, six extraction types, five task states, complete-upload processing, human approval, retention and project chat. The implemented health contract is unchanged. The matrix tracks foundation evidence and remaining product verification. [Traceability matrix](requirements/TRACEABILITY.md) and [contract notes](api/CONTRACT_NOTES.md)

The final review aligned the meeting upload coverage, pause reason and extraction evidence contracts. It also recorded the required Smart Mute platform coverage and corrected the manual-task relationship in the database diagram.

## 0.1.1 · 2026-12-05 · Architecture reconciliation

Clarified the intended stack, evidence for the current foundation, and the proposed lifecycle and audio boundaries for FR-005 and FR-007 through FR-016. Preserved all 24 requirement IDs, decision statuses and API schema constraints. Documented open approvals, including the stage of the reported Baseline audio requirement and the availability of the separate D1–D12 records. The thesis continues to distinguish design from implementation and evaluation evidence. [Decision register](decisions/README.md) and [system architecture](architecture/SYSTEM_ARCHITECTURE.md)

## 0.1.0 · 2026-12-02 · TM-DOC-001

Initial review draft based on [TM-002 at 7c78702](https://github.com/Meeting-Trace-b013/TraceMate/commit/7c787028008df88be872da4c48e3de11b215e269). Established FR-001 through FR-017 and NFR-001 through NFR-007, their acceptance criteria and a matrix separating present evidence from planned tests. Added seven thesis chapters, primary-source literature notes and the documentation impact and versioning workflow.

The foundation and its contract suite support the current implementation account. The SRS awaits team review. ADR 001 remains accepted, ADR 007 remains deferred and the other eight TM-002 decisions remain proposed. Hardware, model and reviewer outcomes await later work. [Decision register](decisions/README.md) and [requirements traceability](requirements/TRACEABILITY.md)
