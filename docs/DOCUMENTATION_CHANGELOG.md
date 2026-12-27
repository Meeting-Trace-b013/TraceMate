# Documentation change history

## 2026-12-27 · Internal beta installers (FR-036, FR-023)

The maintainer asked for an app that teammates can install. Electron Forge now makes macOS and Windows installers of an internal beta that connects to the team server and has the Zoom check on. The requirement is unchanged and stays open: public releases, use on real Windows computers and signing are missing.

- **[ADR 045](decisions/045-internal-beta.md)** (new) records the build profile, the update channel and the signing options. It narrows **[ADR 002](decisions/002-mute-observations.md)** and **[ADR 042](decisions/042-default-mute-only.md)**: the Zoom checks are no longer development only.
- **[INTERNAL_BETA](development/INTERNAL_BETA.md)** (new) is the guide to install, build and publish.
- **[TEST_STRATEGY](TEST_STRATEGY.md#internal-beta-installers-fr-036-2026-12-27)**, **[TRACEABILITY](requirements/TRACEABILITY.md)** and the **[cross-platform tracker](development/CROSS_PLATFORM_VERIFICATION.md)** list the checks and what is still to run.

## 2026-12-27 · Thesis and overview wording checked against the code (FR-013, FR-016, FR-017, FR-023, FR-031, FR-040)

A review of the graduation deliverables found statements that went further than the code: chat described as built, recording described without its conditions, every task described as carrying evidence, and the second summary language described as certain. The same statements were checked in the repository's own documents and corrected where they appeared. No requirement, API or behaviour changed, and the baseline stays 0.37.0.

- The **[thesis](thesis/README.md)** chapters 1, 3, 4, 5, 6 and 7 now state the recording conditions, Smart Mute's current checks, manual tasks and how they gain evidence, the owner and deadline flags, the summary language order and `summary_unavailable`, the provider switch, phase-2 chat, and the transcript-order and English-spelling changes of ADR 013, ADR 032 and ADR 044.
- The **[README](../README.md)**, the **[architecture overview](architecture/overview.md)**, **[SYSTEM_ARCHITECTURE](architecture/SYSTEM_ARCHITECTURE.md#project-chat)** and the **[demo story](DEMO_STORY.md)** follow.

## 2026-12-27 · Clearer items and summaries after two test meetings (FR-013, FR-014, FR-028, FR-029)

Two test meetings showed task titles that repeat the deadline, the same missing owner as both a task and a problem, a summary that kept an old date beside the new one, and English words left in Arabic letters. The prompts (`tm-extract-6`, `tm-summary-4`) and the matching of named English words changed. No requirement, API or database change.

- **[ADR 020](decisions/020-extraction-stage.md#clearer-prompts-2026-12-27)** records the prompt rules, and **[ADR 044](decisions/044-english-words.md)** the article rule.
- The **[extraction worker README](../services/extraction-worker/README.md)** and **[TEST_STRATEGY](TEST_STRATEGY.md#clearer-prompts-fr-014-fr-028-2026-12-27)** follow.

## 2026-12-27 · Arabic text that starts with an English word (FR-028)

Arabic summary lines, titles and transcript lines that began with an English name or word were laid out left to right. The summary now follows its language, and titles and transcript lines are right to left when they hold any Arabic letter. No requirement changed.

- **[DESIGN_SYSTEM](design/DESIGN_SYSTEM.md)** records the rule, and **[TEST_STRATEGY](TEST_STRATEGY.md#direction-of-arabic-text-that-starts-in-english-fr-028-2026-12-27)** the checks.

## 2026-12-27 · Task and item titles in Arabic or English (FR-028)

A team member asked for tasks in English, or in Arabic with the English words kept, chosen by each user like the summary. The worker now writes each AI title in both languages and the account's saved summary language picks the one shown. Tested with synthetic data, not yet with a real model.

- **[SRS](requirements/SRS.md#fr-028)** extends FR-028, and **[TRACEABILITY](requirements/TRACEABILITY.md#item-and-task-titles-in-both-languages-unassigned)** links the evidence.
- **[ADR 041](decisions/041-summary-language.md#titles-in-both-languages-2026-12-27)** records the rules, with a note in **[ADR 020](decisions/020-extraction-stage.md#title-language-2026-12-24)** and the [decision register](decisions/README.md). Approval is not recorded yet.
- **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)**, the **[OpenAPI contract](api/openapi.yaml)** and **[WORKER_API](api/WORKER_API.md)** add `titles` and one read route. **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** adds migration 0033.
- **[DESIGN_SYSTEM](design/DESIGN_SYSTEM.md)**, **[TEST_STRATEGY](TEST_STRATEGY.md#titles-in-both-languages-fr-028-2026-12-27)** and the **[extraction worker README](../services/extraction-worker/README.md)** follow.

The requirements baseline is 0.37.0.

## 2026-12-27 · English words in English letters (FR-013, FR-018, FR-027)

In a real meeting the speech engine wrote English words in Arabic letters (`المينيو سكرين`). The worker now puts them in English letters before it publishes the transcript. No requirement changed, and it is not yet run with a real model.

- **[ADR 044](decisions/044-english-words.md)** (new) records the step, its checks and the alternatives. The [decision register](decisions/README.md) lists it.
- The **[speech worker README](../services/speech-worker/README.md)**, **[extraction worker README](../services/extraction-worker/README.md)**, **[TRACEABILITY](requirements/TRACEABILITY.md)** and **[TEST_STRATEGY](TEST_STRATEGY.md#english-words-in-english-letters-fr-013-fr-018-2026-12-27)** follow.

## 2026-12-27 · Transcript lines keep their order with noisy microphones (FR-013, FR-027)

In a real meeting, background sound hid the silence between two answers, so they became one line in the wrong place. Silero is now the detector of every worker and is never replaced silently. Lines are also split at gaps between words, and one participant's lines are joined again when nobody else spoke. Recording, upload, clocks and the API are unchanged, and no requirement changed.

- **[ADR 013](decisions/013-speech-stage.md#speech-detector-vad-01-and-vad-03-2026-12-27)** records the detector rules and the threshold measurement. **[ADR 032](decisions/032-cohere-speech-engine.md#gaps-between-words-fr-013-2026-12-27)** records the split and join rules.
- The **[speech worker README](../services/speech-worker/README.md)**, **[DEPLOYMENT](development/DEPLOYMENT.md)**, **[TRACEABILITY](requirements/TRACEABILITY.md)** and **[TEST_STRATEGY](TEST_STRATEGY.md#transcript-line-order-with-noisy-microphones-fr-013-fr-027-2026-12-27)** follow.

## 2026-12-27 · BLIP, the companion (FR-051, FE-10)

The project's author asked for an interactive companion on 2026-12-27 and approved its character sheet. BLIP lives on top of the workspace, reacts to people and to what TraceMate already reports, and can be turned off in the new **App settings** page. It presses no control and reads no audio. Recording, consent, Smart Mute, processing and the API are unchanged.

- **[SRS](requirements/SRS.md#fr-051)** adds FR-051, and **[TRACEABILITY](requirements/TRACEABILITY.md)** links its evidence.
- **[FE-10 companion record](design/FE-10-COMPANION.md)** (new) describes the parts, the reactions, how BLIP stays out of the way, and the checks.
- **[DESIGN_SYSTEM](design/DESIGN_SYSTEM.md)** allows BLIP as the second decorative animation. **[TEST_STRATEGY](TEST_STRATEGY.md#fe-10-the-companion)** and the **[thesis](thesis/05-implementation.md)** follow.

The requirements baseline is 0.36.0.

## 2026-12-27 · Insights page, silent participants and dragging tasks (FR-011, FR-015, FR-017, FR-030)

The project's author asked for three improvements on 2026-12-27. **Insights** replaces the Review entry and adds the approved decisions, questions and problems and the rejected suggestions. A participant who was muted for a whole meeting no longer counts as a missing recording, once their own TraceMate confirms it. A task card can be dragged to another column. Implemented, not Verified on two laptops.

- **[SRS](requirements/SRS.md)** extends FR-011, FR-015, FR-017 and FR-030, and **[TRACEABILITY](requirements/TRACEABILITY.md)** links the evidence.
- **[ADR 030](decisions/030-processing-jobs.md#participants-with-no-recorded-audio-2026-12-27)** and **[ADR 027](decisions/027-upload-queue.md#nothing-was-recorded-2026-12-27)** record who may confirm that nothing was recorded, and when. **[ADR 038](decisions/038-realtime-events.md)** sends an approval's signal to every member.
- **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)** and the **[OpenAPI contract](api/openapi.yaml)** add three routes. **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** adds migration 0032 and journal schema v13.
- **[DESIGN_SYSTEM](design/DESIGN_SYSTEM.md)**, **[TEST_STRATEGY](TEST_STRATEGY.md#insights-silent-participants-and-moving-tasks-2026-12-27)** and the **[thesis](thesis/05-implementation.md)** follow.

The requirements baseline is 0.35.0.

## 2026-12-27 · The meeting panel shows who is in the meeting, by status (FR-039)

The maintainer approved the Grouped by Status design. The panel beside the meeting room is now **In this meeting**: only people who are in the meeting, grouped as Recording, Ready, Paused, No consent and No signal, with counts, collapsible groups and a search. It no longer lists members who have not joined, and no longer shows roles, meeting apps, upload counts or the legend. The API, consent and recording rules are unchanged.

- **[SRS](requirements/SRS.md#fr-039)** rewrites FR-039 and its acceptance. **[TRACEABILITY](requirements/TRACEABILITY.md)** follows; the row stays Implemented.
- **[ADR 040](decisions/040-meeting-host-authorization.md#in-this-meeting-2026-12-27)** records the groups and why the silence after a normal stop is not No signal.
- **[DESIGN_SYSTEM](design/DESIGN_SYSTEM.md)** describes the panel and adds `--status-no-signal`. **[TEST_STRATEGY](TEST_STRATEGY.md#meeting-panel-feat-07)**, the **[demo story](DEMO_STORY.md)** and the **[thesis implementation chapter](thesis/05-implementation.md)** follow.

The requirements baseline is 0.34.0.

## 2026-12-26 · Refused recordings say why, and Retry now can recover them (REC-05 to REC-07)

A recording whose start the server refused was shown as a missing project role and stayed blocked for good. The upload panel now names the real cause. **Retry now** checks the recording against the consent and recording times that the server holds, corrects its start only within what was measured, and sends it once. A recording without that proof stays blocked on the computer. The server's rules are unchanged, and no requirement changed.

- **[ADR 027](decisions/027-upload-queue.md#recovery-of-refused-recordings-rec-05-to-rec-07-2026-12-26)** records the refusal names, the eligibility rules, the duplicate protection and the limits. **[ADR 010](decisions/010-clock-alignment.md#use)** and the **[decision register](decisions/README.md)** follow.
- **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)** and the **[OpenAPI contract](api/openapi.yaml)** add `GET /participants/{participantId}/recording-evidence`. **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** adds journal schema v12.
- **[TEST_STRATEGY](TEST_STRATEGY.md#refused-uploads-and-their-recovery-rec-05-to-rec-07)** lists the tests, and **[TRACEABILITY](requirements/TRACEABILITY.md)** links them from FR-010.

## 2026-12-26 · Recordings keep their place from the first sample (REC-01 to REC-04)

Someone who joined while the Host was already recording could lose the whole recording, because its estimated start reached back before their consent. A slow computer could shift a recording's start, and correcting one recording window could move the audio of the window before it. All three are fixed on the desktop. The server's consent and timing rules are unchanged, and no requirement changed.

- **[ADR 010](decisions/010-clock-alignment.md#use)** describes the first sample's range, the consent floor, the wait after a new consent and the manifest samples at each window's end. ADRs **[022](decisions/022-recorder-core.md#chunking-and-timing)**, **[024](decisions/024-recording-lifecycle.md#audio-and-timing)** and **[027](decisions/027-upload-queue.md)** follow.
- **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)** and the **[OpenAPI contract](api/openapi.yaml)** add the optional `consentGrantedAt` to the caller's own attendance.
- **[TEST_STRATEGY](TEST_STRATEGY.md#recording-start-late-joiners-and-windows-rec-01-to-rec-04)** adds the end-to-end timeline test, and **[TRACEABILITY](requirements/TRACEABILITY.md)** links it from FR-026.

## 2026-12-26 · A recording that starts at once is no longer refused (FR-040)

When a desktop began recording within a few milliseconds of the Host's **Start recording**, its estimated start could fall just before the press. The server refused the session with `group_recording_inactive`, and none of that desktop's audio for the meeting was uploaded. An estimate that is early by no more than its own uncertainty now becomes the time of the press. The server's rule is unchanged, and no requirement changed.

## 2026-12-26 · Documents agree with the code and the latest decisions (DOC-23)

Every project document was read against the code and the decisions up to FIX-10. Where a document still stated a retired rule as current, it now states today's rule, and historical sections gained a dated Superseded note instead of being rewritten. No requirement, decision or scope changed.

- **[SRS](requirements/SRS.md)** rewrites the Client paragraph to today's app (consent only in Settings, Privacy stop and Record again, the Zoom check only in a development session), states that the worker audio read asks only for quarantine, updates the delivery paragraph to 2026-12-26 and adds the Zoom M9 rule to the mute table.
- **[TRACEABILITY](requirements/TRACEABILITY.md)** adds 19 Superseded notes (in-meeting consent, manual controls, Strict and the override, upload holds on withdrawal, D6, R12 and R13, the old speech chain) and corrects the FR-004, FR-006 to FR-008, FR-011, FR-021 to FR-025, NFR-003 and NFR-004 rows.
- **Decisions.** The **[register](decisions/README.md)** no longer lists settled points (D6, ownership transfer and removal, deletion authority, task priority) as open. **ADRs [015](decisions/015-meetings-and-consent.md), [018](decisions/018-audio-chunk-intake.md), [024](decisions/024-recording-lifecycle.md), [026](decisions/026-browser-extension-link.md), [030](decisions/030-processing-jobs.md), [033](decisions/033-results-persistence.md), [037](decisions/037-account-recording-consent.md) and [040](decisions/040-meeting-host-authorization.md)** gain notes or corrections.
- **Contracts and architecture.** **[WORKER_API](api/WORKER_API.md)**, **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)**, the **[OpenAPI](api/openapi.yaml)** descriptions, the **[architecture overview](architecture/overview.md)**, **[SYSTEM_ARCHITECTURE](architecture/SYSTEM_ARCHITECTURE.md)** and **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** describe the quarantine-only audio read, the expected set after a withdrawal, uploads that continue after a withdrawal and the unused Redis.
- **Guides.** **[TEST_STRATEGY](TEST_STRATEGY.md)**, the design records, the development guides, the **[thesis](thesis/README.md)**, the **[demo story](DEMO_STORY.md)**, the root README, the API modules README and the speech worker README follow.

Open: the [recording consent notice](legal/recording-consent.md) names Cohere and Groq, but `tm-speech work` still asks for `--allow-providers` (ADR 030, D7). The [Privacy Policy](legal/privacy-policy.md) says audio stays until a person asks for deletion and does not mention that the Leader can delete a meeting or a project ([FR-048](requirements/SRS.md#fr-048), [FR-050](requirements/SRS.md#fr-050)); changing it needs a new version that everyone accepts again. The legal texts were not changed.

The requirements baseline is 0.33.1.

## 2026-12-25 · A removed member's uploads still finish (FR-044)

When the Leader removed someone whose desktop was still sending a recording of an earlier meeting, the server refused the rest of it with `404`, and that recording stayed incomplete. The removed account can now finish uploading its own recordings, under the same consent and timing rules, and nothing else.

- **[SRS](requirements/SRS.md#fr-044)** FR-044 says so and adds the check; **[TRACEABILITY](requirements/TRACEABILITY.md)** links the test.
- **[ADR 040](decisions/040-meeting-host-authorization.md#pending-uploads-after-removal-fix-10-2026-12-25)** records the maintainer decision of 2026-12-25, and the **[decision register](decisions/README.md)** its status. **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)**, the **[OpenAPI contract](api/openapi.yaml)** and **[TEST_STRATEGY](TEST_STRATEGY.md#removed-members-pending-uploads-fix-10)** follow.

The requirements baseline is 0.33.0.

## 2026-12-25 · The Leader archives or deletes a project (FR-050)

A project with meetings or tasks could not be removed, and a finished one stayed on everyone's list. The Leader can now archive it, keeping everything read-only and visible only to them, or delete it with all its history after typing its name.

- **[SRS](requirements/SRS.md#fr-050)** adds FR-050 and rewrites FR-004's retention clause and the Leader's actor row; **[TRACEABILITY](requirements/TRACEABILITY.md)** adds its row.
- **[ADR 043](decisions/043-meeting-and-project-deletion.md#project-archive-and-deletion-feat-11)** records D11 to D16 and the **[decision register](decisions/README.md)** its status. **[CONTRACT_NOTES](api/CONTRACT_NOTES.md#archiving-and-deleting-a-project-feat-11)**, the **[OpenAPI contract](api/openapi.yaml)**, **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** (migration 0031) and **[TEST_STRATEGY](TEST_STRATEGY.md#archive-or-delete-a-project-feat-11)** follow.

The requirements baseline is 0.32.0.

## 2026-12-25 · The team server restarts and retries its backup

The team server's database did not start again with Docker, and a nightly backup was lost whenever Docker was closed at 02:30.

- **[DEPLOYMENT](development/DEPLOYMENT.md#nightly-postgresql-and-audio-backups)** describes the hourly job, its wait during a recording, its warning and the automatic restart. **[ADR 019](decisions/019-leader-hosted-deployment.md#backup-and-access-follow-up)** and **[TEST_STRATEGY](TEST_STRATEGY.md#server-deployment-verification)** follow.

## 2026-12-25 · Lost connections and stops show faster (FR-039)

The panel could keep Recording for 20 seconds after the Host's stop, and a dead connection froze a screen for up to 45. Both now show within seconds.

- **[ADR 038](decisions/038-realtime-events.md#faster-notice-of-lost-connections-2026-12-25)** records the old and new times and what did not change. **[ADR 028](decisions/028-recorder-presence.md)** and **[ADR 040](decisions/040-meeting-host-authorization.md)** follow.
- **[SRS](requirements/SRS.md#fr-039)** FR-039, **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)**, the **[OpenAPI contract](api/openapi.yaml)** and **[TEST_STRATEGY](TEST_STRATEGY.md#faster-notice-of-lost-connections-2026-12-25)** follow.

The requirements baseline is 0.31.0, for this and the three entries below.

## 2026-12-25 · Hosting moves by itself when the Host is gone (FR-049)

A meeting whose Host lost their connection waited for a Leader or Co-Leader to take over. After 60 seconds the server now makes the Leader, a Co-Leader or a Member in the meeting the Host.

- **[SRS](requirements/SRS.md#fr-049)** adds FR-049, and **[TRACEABILITY](requirements/TRACEABILITY.md#project-leadership-adr-039)** its row.
- **[ADR 040](decisions/040-meeting-host-authorization.md#automatic-host-change-fr-049-2026-12-25)** records the order, the timing and when the server does not trust silence. **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)**, the **[OpenAPI contract](api/openapi.yaml)** and **[TEST_STRATEGY](TEST_STRATEGY.md#automatic-host-change-fr-049)** follow.

## 2026-12-25 · A first upload can arrive after the meeting (FR-010)

Someone whose connection dropped before their first upload lost the whole recording when the meeting ended meanwhile, because the server registered recordings only in a live meeting. It now does so for 24 hours after the end.

- **[ADR 027](decisions/027-upload-queue.md#late-upload-sessions-fr-010-2026-12-25)** records the rule and its limits. **[ADR 018](decisions/018-audio-chunk-intake.md)**, **[ADR 024](decisions/024-recording-lifecycle.md)**, **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)** and the **[OpenAPI contract](api/openapi.yaml)** follow.
- **[SRS](requirements/SRS.md#fr-010)** FR-010, **[TRACEABILITY](requirements/TRACEABILITY.md)** and **[TEST_STRATEGY](TEST_STRATEGY.md#late-upload-sessions-fr-010)** follow.

## 2026-12-25 · Offline audio survives a crash (FR-040)

Audio recorded without the server waited in memory, so a crash lost it. It is now also kept on the computer, encrypted, and settled with the server later. Without any network connection, a recording ends after 2 minutes instead of 10.

- **[ADR 024](decisions/024-recording-lifecycle.md#offline-chunks-on-disk-fr-040-2026-12-25)** records the rule, its limits and its trade-offs. **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** adds the local journal's schema v11.
- **[SRS](requirements/SRS.md#fr-040)** FR-040, **[TRACEABILITY](requirements/TRACEABILITY.md)**, **[TEST_STRATEGY](TEST_STRATEGY.md#offline-chunks-on-disk-fr-040)**, ADR 034 and the agent instructions follow.

## 2026-12-25 · Progress reports suggest a task's new status (FR-029)

When someone reports progress on their own open task, the suggestion now names the task and the status the report implies. The reviewer changes the task or leaves it as it is when they approve. Prompt `tm-extract-4` adds only this status and has not been scored yet.

- **[ADR 035](decisions/035-extraction-publishing-and-duplicates.md#progress-status-suggestions-fr-029)** records the matching, the reviewer's choice and who may make it, as Proposed. **[ADR 020](decisions/020-extraction-stage.md)** names the prompt.
- **[CONTRACT_NOTES](api/CONTRACT_NOTES.md)**, the **[OpenAPI contract](api/openapi.yaml)**, the **[worker API](api/WORKER_API.md)**, **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** (migration 0030), **[TEST_STRATEGY](TEST_STRATEGY.md)**, **[TRACEABILITY](requirements/TRACEABILITY.md)** and the **[extraction worker README](../services/extraction-worker/README.md)** follow. Extraction worker 0.2.0.

## 2026-12-25 · The Leader can delete a meeting (FR-048)

The maintainer asked that the Leader can delete meetings, with the desktop following. They chose that only the Leader deletes, only a scheduled or ended meeting, that approved tasks stay without their link, that desktops remove their copy with a one-time notice, and that viewers return to a safe screen with a notice.

- **[ADR 043](decisions/043-meeting-and-project-deletion.md)** records the authority, the purge, the trigger split, the tombstones and `410`, the audio queue and the desktop removal. **[ADR 007](decisions/007-retention-deletion.md#risks-and-open-details)** points to it.
- **[SRS](requirements/SRS.md#fr-048)** adds FR-048, and **[TRACEABILITY](requirements/TRACEABILITY.md)** its row.
- **[CONTRACT_NOTES](api/CONTRACT_NOTES.md#deleting-a-meeting-feat-10)**, the **[OpenAPI contract](api/openapi.yaml)**, the **[worker API](api/WORKER_API.md)**, **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** (migration 0029, journal v10) and **[TEST_STRATEGY](TEST_STRATEGY.md#delete-meeting-feat-10)** follow.

The requirements baseline is 0.30.0.

## 2026-12-25 · Anyone can leave a meeting and join it again (FR-046, FR-047)

The maintainer asked that anyone can leave a meeting, and chose that the Host hands hosting on or ends the meeting first. Rejoining is allowed, closing TraceMate counts as leaving after 45 seconds, and every join and leave is kept. They postponed the check that the person also left the conference call.

- **[SRS](requirements/SRS.md#fr-046)** adds FR-046 (leave and rejoin) and FR-047 (the conference-app check, Postponed). **[TRACEABILITY](requirements/TRACEABILITY.md#project-leadership-adr-039)** adds both rows.
- **[ADR 040](decisions/040-meeting-host-authorization.md#leave-meeting-feat-09-2026-12-25)** records the stays, the disconnect sweep, the Host's choice and why a quit TraceMate is `disconnected` rather than `app_closed`.
- **[CONTRACT_NOTES](api/CONTRACT_NOTES.md#leaving-a-meeting-feat-09)**, the **[OpenAPI contract](api/openapi.yaml)**, **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** (migration 0028) and **[TEST_STRATEGY](TEST_STRATEGY.md#leave-meeting-feat-09)** follow.

The requirements baseline is 0.29.0.

## 2026-12-25 · The Zoom check restarts and reads the Meeting menu (FR-023)

Joining a Zoom call after the recording had started ended the Zoom mute check for the whole recording, so later mutes were missed. A new check now starts by itself. On macOS it also reads the mute state from Zoom's Meeting menu, because a hidden toolbar resumed a muted recording.

- **[ADR 002](decisions/002-mute-observations.md#zoom-check-restarts-fr-023-2026-12-25)** records the cause, the rule and its limits, and the [Meeting menu](decisions/002-mute-observations.md#zoom-meeting-menu-on-macos-fr-023-2026-12-25).
- **[TEST_STRATEGY](TEST_STRATEGY.md#zoom-desktop-on-windows-development-prototype)** and **[TRACEABILITY](requirements/TRACEABILITY.md)** follow.

- **[ADR 042](decisions/042-default-mute-only.md#a-zoom-mute-stands-until-zoom-shows-a-change-m9-2026-12-25)** adds M9: a Zoom mute stands until Zoom shows a change. **[SRS](requirements/SRS.md#fr-024)** FR-024 and the agent instructions follow.

The requirements baseline is 0.28.8.

## 2026-12-25 · Recording goes on while the connection is lost (FR-040)

A short outage ended a recording and lost minutes of speech. An open recording now goes on for up to 10 minutes without the server, and a failed check is tried again by itself.

- **[ADR 024](decisions/024-recording-lifecycle.md#offline-recording-fr-040-2026-12-25)** records the cause, the rule and its trade-offs. It supersedes the transient recovery rule, and **[ADR 034](decisions/034-leader-orchestrated-recording.md)** points to it.
- **[ADR 027](decisions/027-upload-queue.md)** adds that a recording closes as soon as its meeting is reported as ended.
- **[SRS](requirements/SRS.md#fr-040)** FR-040, **[TRACEABILITY](requirements/TRACEABILITY.md)**, **[TEST_STRATEGY](TEST_STRATEGY.md#offline-recording-fr-040)** and the agent instructions follow.

The requirements baseline is 0.28.7.

## 2026-12-25 · Extraction repeats, deadlines, models and long summaries (FR-028, FR-029)

Different tasks were merged, some deadlines were wrong or missing, a deadline changed later in the meeting was ignored, two models in the default chain were shut down, long summaries repeated topics, and the Arabic and English summaries could list different next steps.

- **[ADR 020](decisions/020-extraction-stage.md#code-check-and-long-summary-fixes-2026-12-24)** records the new rules, which are Proposed, and the [retired Groq models](decisions/020-extraction-stage.md#retired-groq-models-2026-12-24).
- **[ADR 041](decisions/041-summary-language.md#second-language-as-a-translation-2026-12-24)** makes the second language a translation of the main summary. The team accepted it on 2026-12-25, and it replaces L2.
- The **[extraction worker README](../services/extraction-worker/README.md#deadlines)** lists the deadline words that are read, the ones that stay without a date and the new flag `deadline_changed`.
- The **[ADR index](decisions/README.md)**, **[system architecture](architecture/SYSTEM_ARCHITECTURE.md)**, **[TRACEABILITY](requirements/TRACEABILITY.md)**, **[TEST_STRATEGY](TEST_STRATEGY.md#summary-language-per-reader-unassigned-2026-12-23)** and the **[thesis](thesis/05-implementation.md)** follow.

The requirements baseline stays 0.28.6: no requirement wording changed.

## 2026-12-24 · Transcript lines no longer cross a long silence (FR-013)

One line could hold sentences spoken minutes apart, so later sentences showed before what others said in between. The speech stage now splits lines at a silence longer than 1 s.

- **[ADR 032](decisions/032-cohere-speech-engine.md#lines-and-long-silences-fr-013-2026-12-24)** records the cause, the rule and the word times now requested from Cohere.
- The **[speech worker README](../services/speech-worker/README.md#cohere-transcribe-first-engine)** and **[TRACEABILITY](requirements/TRACEABILITY.md)** follow.

The requirements baseline stays 0.28.6: no requirement wording changed.

## 2026-12-24 · Summaries are checked for their language (FR-028)

A model could answer in English when asked for the Arabic summary, and the worker stored it as Arabic. The worker now checks each reply and asks again.

- **[ADR 041](decisions/041-summary-language.md#language-check-fr-028-2026-12-24)** records the check. The rule is Proposed.
- The **[extraction worker README](../services/extraction-worker/README.md#summarize-a-meeting)**, **[TRACEABILITY](requirements/TRACEABILITY.md)** and **[TEST_STRATEGY](TEST_STRATEGY.md#summary-language-per-reader-unassigned-2026-12-23)** follow.

The requirements baseline stays 0.28.6: no requirement wording changed.

## 2026-12-24 · The final chunk survives the Host's stop (FR-040)

When the Host stopped the group recording and the meeting went on, the API refused each participant's last chunk. The desktop now cuts it at the stop, as it does at a meeting end.

- **[ADR 024](decisions/024-recording-lifecycle.md#host-stop-and-the-final-chunk-fr-040-2026-12-24)** records the cause and the rule.
- **[OpenAPI](api/openapi.yaml)** and the **[contract notes](api/CONTRACT_NOTES.md)** add `recordingStoppedAt` to own attendance.
- **[TEST_STRATEGY](TEST_STRATEGY.md#host-stop-and-the-final-chunk-fr-040)** and **[TRACEABILITY](requirements/TRACEABILITY.md)** follow.

The requirements baseline stays 0.28.6: no requirement wording changed.

## 2026-12-24 · A failed job can be retried from where it stopped (FR-012)

A job resumed after its transcript was saved failed again, because a rerun copied no results, and the app had no way to start one. A rerun now carries the saved results, and the Meeting Host has a **Retry processing** button.

- **[ADR 033](decisions/033-results-persistence.md#rerun-carry-over-fr-012-unassigned)** records the carry-over and migration 0027. **[ADR 006](decisions/006-reviewer-permissions.md#items-of-a-resumed-job)** says which items of a resumed job can be approved. Both rules are Proposed. ADRs 030 and 035 point to them.
- **[OpenAPI](api/openapi.yaml)**, the **[contract notes](api/CONTRACT_NOTES.md)** and the **[worker API](api/WORKER_API.md)** describe what a rerun copies and the `job_superseded` review refusal.
- **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)**, **[TRACEABILITY](requirements/TRACEABILITY.md)**, **[TEST_STRATEGY](TEST_STRATEGY.md)** and the **[thesis implementation chapter](thesis/05-implementation.md)** follow.

The requirements baseline stays 0.28.6: no requirement wording changed.

## 2026-12-24 · Suggestion titles follow the meeting's language (FR-014)

English meetings got titles that were half Arabic, because the worker asked for Arabic titles for every meeting.

- **[ADR 020](decisions/020-extraction-stage.md#title-language-2026-12-24)** records the rule, which is Proposed.
- The **[extraction worker README](../services/extraction-worker/README.md#run-as-a-pipeline-stage)** and **[TEST_STRATEGY](TEST_STRATEGY.md)** follow.

The requirements baseline stays 0.28.6: no requirement wording changed.

## 2026-12-24 · Approval keeps the meeting's deadline (FR-016)

Approving a task suggestion directly dropped the date the AI resolved from the meeting. The approval now carries it as `dueAt`, in the reviewer's time zone.

- **[ADR 035](decisions/035-extraction-publishing-and-duplicates.md#the-deadline-at-approval)** gains the approval rule and narrows its open time-zone question.
- **[OpenAPI](api/openapi.yaml)** and the **[contract notes](api/CONTRACT_NOTES.md)** describe the optional `dueAt` of an approval. The **[thesis implementation chapter](thesis/05-implementation.md)** said the date became a deadline only when a reviewer saved it.
- **[TEST_STRATEGY](TEST_STRATEGY.md)** names the new Review page and API tests.

The requirements baseline stays 0.28.6: no requirement wording changed.

## 2026-12-24 · Light workspace (FE-09)

**Approval.** On 2026-12-24 a project member asked for the rest of the new design to be applied after FE-08 merged, for the policy tables to be included, and for the docs that then contradict it to be fixed. Maintainer approval is the pull request's to record.

- **[FE-09 workspace record](design/FE-09-WORKSPACE.md)** (new). It records the light workspace, the sliding sidebar, the page strip, the line, the policy tables, the contrast figures, the Chromium checks and the Electron checks that have not run.
- **[DESIGN_SYSTEM](design/DESIGN_SYSTEM.md)** said the workspace uses the dark palette, the system typeface, 36 px controls, 6 px radii, a 240 px sidebar, and leading or warning bars on the recorder console, review cards, overdue tasks and notices. It now describes the one light theme, Figtree everywhere, the new sizes, the tints and the sidebar.
- **[FE-08](design/FE-08-SIGN-IN.md)** said the workspace keeps the dark palette and the system typeface. It gains a superseded-in-part note, as do **[FE-03](design/FE-03-SHELL.md)** (sidebar look and sizes), **[FE-07](design/FE-07-LIVE-RECORDING.md)** (the console's leading bar), **[FE-05](design/FE-05-PROJECTS-MEMBERS.md)** and **[FE-06](design/FE-06-MEETINGS-CONSENT.md)** (look only).
- **[TRACEABILITY](requirements/TRACEABILITY.md#fe-09--light-workspace)** and **[TEST_STRATEGY](TEST_STRATEGY.md#fe-09-light-workspace)** gain FE-09 sections, and the FE-08 traceability row no longer says the workspace is dark. The [thesis implementation chapter](thesis/05-implementation.md), the [redesign plan](design/AUDIT.md) and the [FE-01 audit](design/FE-01-AUDIT.md) follow.

The [legal texts](legal/README.md) are unchanged: only the way their tables are drawn changed. The requirements baseline stays 0.28.6.

## 2026-12-24 · One-line sign-in (FE-08)

**Approval.** On 2026-12-24 the maintainer chose the "one line" sign-in design and asked for it to be built, with every function kept and the contradicting docs updated.

- **[FE-08 sign-in record](design/FE-08-SIGN-IN.md)** (new). It records the light token mapping and its contrast, the bundled Figtree typeface and the `font-src 'self'` policy, the decorative line and why it never touches audio, the Windows Electron evidence and the deferred macOS checks. Captures are in [`baseline/fe-08/`](design/baseline/fe-08/).
- **[DESIGN_SYSTEM](design/DESIGN_SYSTEM.md)** said the renderer loads only the dark palette, that a light theme would need its own mapping, and that the system typeface and 6 px control radii apply everywhere. It now names the account screens' light mapping, typeface, title size, field sizes and the line as the one continuous animation. The workspace rules are unchanged.
- **[FE-04](design/FE-04-AUTHENTICATION.md)** gains a superseded-in-part note: its behavior holds, but the visuals and contrast figures are FE-08's now.
- **[TRACEABILITY](requirements/TRACEABILITY.md#fe-08--one-line-sign-in)** and **[TEST_STRATEGY](TEST_STRATEGY.md#fe-08-one-line-sign-in)** gain FE-08 sections. The [thesis implementation chapter](thesis/05-implementation.md), the [redesign plan](design/AUDIT.md) and the [FE-01 audit](design/FE-01-AUDIT.md) mention it.

## 2026-12-23 · Terms terms-v4, recording notice recording-v5 and the final contradiction check (DOC-22)

**Approval.** On 2026-12-23 the maintainer asked for the two items DOC-21 left open, in one final PR with a further contradiction check.

- **[Terms of Service](legal/terms-of-service.md) `terms-v4` and [recording notice](legal/recording-consent.md) `recording-v5`.** The only change from `terms-v3` and `recording-v4` is the Settings page name, now **Privacy & recording** as the app writes it. Migration `0026_policy_label` stores both word for word, and `currentPolicyVersions` names them. Every account is asked once at its next sign-in to accept the Terms and confirm recording consent; until it does, the account is not recorded. Its Privacy Policy acceptance (`privacy-v4`) is kept. A new API test covers an account that accepted `terms-v3`, `privacy-v4` and `recording-v4`.
- **Agreement prompt.** Its heading and introduction now name only the texts still to answer, for example "Review the Privacy Policy" when only that changed, instead of always "Review the Terms and your recording choice". Desktop tests cover all three, one, and the Terms with recording.
- **Docs.** The [legal README](legal/README.md), [ADR 037](decisions/037-account-recording-consent.md) and [DATABASE_DESIGN](architecture/DATABASE_DESIGN.md) name the new versions. Code comments and the [OpenAPI](api/openapi.yaml) description use the page's name.
- **[DEMO_STORY](DEMO_STORY.md)** said the meeting panel shows each laptop's mute mode. Since [ADR 042](decisions/042-default-mute-only.md) it shows none. The meeting-panel row of [TEST_STRATEGY](TEST_STRATEGY.md#meeting-panel-feat-07) said the same and now says the panel names no mode.
- **[TEST_STRATEGY](TEST_STRATEGY.md)** gains a note at the top, beside the Smart Mute and roles notes: run logs that press Enable, Start, Pause, Resume, Stop or Keep paused on a participant's recorder predate [FR-040](requirements/SRS.md#fr-040). Today the Host's **Start recording** starts every consented, joined laptop, and the participant has **Privacy stop**, **Record again** and **Try again**.

The requirements baseline stays 0.28.6: no requirement wording changed.

## 0.28.6 · 2026-12-23 · Fifteenth contradiction check (DOC-21)

A further pass after #144 that compared the docs with `privacy-v4`: retention statements outside the legal texts, the policy versions named in the test protocols and guides, the agreement gate, and the Settings page name. The retention statements are requirements and designs (FR-034, FR-035, ADR 007, the archival row of SYSTEM_ARCHITECTURE), not claims that deletion runs. The earlier PowerShell recipes that call the retired consent route are covered by the [TEST_STRATEGY note](TEST_STRATEGY.md) on them. Fixed:

- **[SRS](requirements/SRS.md) (0.28.6)** [FR-041](requirements/SRS.md#fr-041) and **[ADR 037](decisions/037-account-recording-consent.md)** wrote "Settings → Privacy & Recording". The desktop names the page **Privacy & recording**, as `privacy-v4` now does.
- **Versions.** The SRS, the traceability matrix and the thesis README move to 0.28.6.

Not changed: the Terms (`terms-v3`) and the recording notice (`recording-v4`) still write "Privacy & Recording". Their stored text is immutable, so changing it needs new versions that every account accepts again.

## 2026-12-23 · Privacy Policy privacy-v4: automatic deletion not running yet (DOC-20)

**Approval.** On 2026-12-23 the maintainer approved the wording of `privacy-v4`, after a check found that `privacy-v3` section 5 described the retention timers without saying plainly that the deletion tooling ([FR-034](requirements/SRS.md#fr-034), [FR-035](requirements/SRS.md#fr-035)) is not built.

- **[Privacy Policy](legal/privacy-policy.md) `privacy-v4`.** Section 5 opens with "Automatic deletion is not running yet": audio stays on the computer and the server until deleted on request, and the 3, 7 and 30 day defaults apply once automatic deletion starts, with a new policy version first. Evidence clips, which are not built, are no longer named. Section 6 names **Settings → Privacy & recording** as the app does. The Terms (`terms-v3`) and the recording notice (`recording-v4`) are unchanged.
- **Code.** Migration `0025_policy_v4` stores the text word for word (the legal drift test compares it with the file), and `currentPolicyVersions` names `privacy-v4`. Every account is asked to accept the new Privacy Policy at its next sign-in; its other acceptances and its consent are kept. A new API test covers an account that accepted `privacy-v3`.
- **Docs.** The [legal README](legal/README.md), [ADR 037](decisions/037-account-recording-consent.md) and [DATABASE_DESIGN](architecture/DATABASE_DESIGN.md) name the new version.

## 2026-12-23 · Maintainer approval of ADR 009, ADR 025 and per-topic summary evidence (DOC-18)

**Approval.** On 2026-12-23 the maintainer accepted as implemented the three built items that DOC-17 left without a recorded approval.

- **[ADR 009](decisions/009-speaker-overlap.md)** (overlap and echo handling) is accepted as implemented. Its thresholds still come from the prototype and are not Verified until measured with two laptops.
- **[ADR 025](decisions/025-unknown-mute-notice.md)**: the notice that remains is accepted as implemented. Its "Proposed details" heading now carries the date, and the link from ADR 034 is updated. The override rules among them were removed by ADR 042. Server-side audit of overrides is not built and is postponed beyond graduation.
- **Per-topic summary evidence** in `MeetingSummary` is accepted as implemented, as recorded in the [matrix](requirements/TRACEABILITY.md#meeting-results-screen-unassigned).
- **Also updated:** the [decision register](decisions/README.md) rows for 009 and 025, and [thesis chapter 5](thesis/05-implementation.md) on the notice.

## 2026-12-23 · Fourteenth contradiction check (DOC-17)

A further pass after #141 that compared every "needs team approval" and "awaits approval" statement outside the ADR bodies with the maintainer's acceptance of 2026-12-23 (DOC-15, DOC-16). The ADR bodies keep their wording under each acceptance note. Fixed:

- **[TRACEABILITY](requirements/TRACEABILITY.md)**: the Task 3.2, Task 3.4 and manifest sealing sections still said the ADR 030 and ADR 027 rules "need team approval"; they now say the maintainer accepted them as implemented on 2026-12-23. The results screen section said no worker publishes a summary; it keeps that as the state of its day and adds that `tm-extract summarize` publishes it now.
- **[TEST_STRATEGY](TEST_STRATEGY.md)** (partial finalize record), **[thesis chapter 5](thesis/05-implementation.md)** (manifest sealing) and **[ADR 020](decisions/020-extraction-stage.md)** (the ADR 035 handoff) now record the same acceptance.

Still not approved, and left as they are: ADR 009 (speaker overlap thresholds), the remaining notice rules of ADR 025 and the per-topic summary evidence that the matrix calls proposed. They were not in the approved groups.

## 0.28.5 · 2026-12-23 · Maintainer approval of the Cohere-first speech chain (DOC-16)

**Approval.** On 2026-12-23 the maintainer approved the deviation of [ADR 032](decisions/032-cohere-speech-engine.md): Cohere Transcribe runs before the Groq Whisper and Faster-Whisper chain named on Features pp. 5 and 10. DOC-15 had left it out because it was not part of that approval.

- **[SRS](requirements/SRS.md) (0.28.5).** The approved deviations section now records the maintainer's approval beside the AI owner's. [FR-027](requirements/SRS.md#fr-027) is unchanged.
- **[ADR 032](decisions/032-cohere-speech-engine.md)** and its row in the [decision register](decisions/README.md) record the approval.
- **Versions.** The SRS, the traceability matrix and the thesis README move to 0.28.5.

## 0.28.4 · 2026-12-23 · Maintainer approval of implemented decisions (DOC-15)

**Approval.** On 2026-12-23 the maintainer accepted, in the DOC-15 review, every decision that was implemented but still recorded as Proposed or "approval not recorded", and postponed the open questions beyond graduation.

- **Accepted as implemented:**
  - [ADRs](decisions/README.md) 008, 016, 017, 021, 022, 023, 024 and 031: the foundation decisions;
  - ADRs 026, 027, 028, 029, 030, 035, 036, 038 and 041: built, but the design was never approved, including their "Proposed, needs team approval" details as the code implements them;
  - [ADR 042](decisions/042-default-mute-only.md): Default-only Smart Mute and its Features deviation, which the maintainer asked for.
  - Each ADR gains a dated acceptance note under its status line. Its "Proposed details" headings now carry the acceptance date, and the links to them are updated.
  - Anything those ADRs propose that the code does not implement is postponed.
- **Postponed beyond graduation:** the [open decisions](decisions/README.md#open-decisions-and-implementation-follow-up) table and [ADR 003](decisions/003-unknown-mute.md#policy-evaluation-task-212)'s open mute rules. The table covers mute edge cases, exceptional privacy and storage, review edge cases, and deployment and measurement thresholds. The code keeps its current behavior for each.
- **[SRS](requirements/SRS.md) (0.28.4).**
  - **Deviations approved:** the Strict-mode deviation (ADR 042) and the per-reader summary language deviation (ADR 041) are now recorded as approved by the maintainer.
  - **Not covered:** the Cohere-first speech chain deviation (ADR 032) still records that maintainer approval is not recorded, because it was not part of this approval.
- **Also updated:** [CONTRACT_NOTES](api/CONTRACT_NOTES.md), [ADR 030](decisions/030-processing-jobs.md) D6, [FE-03](design/FE-03-SHELL.md) and the [matrix](requirements/TRACEABILITY.md) display-name note.
- **Versions:** the SRS, the traceability matrix and the thesis README move to 0.28.4.

## 0.28.3 · 2026-12-23 · Thirteenth contradiction check (DOC-14)

A further pass after #138 that compared the "proposed" and "planned" labels in the [decision register](decisions/README.md), the ADRs and the SRS with each ADR's own status and the code. The register's "Proposed … approval not recorded" entries are kept: its legend uses Proposed for a decision whose approval is not recorded, apart from delivery. Fixed:

- **[Decision register](decisions/README.md)**: ADR 034's row still said "implementation planned in delivery steps 1–10"; its status records steps 1–5 and 8 delivered and step 6 replaced by account consent. ADR 040's row said FR-040 was "only partly delivered"; ADR 040 and the matrix record it implemented on 2026-12-22.
- **[ADR 040](decisions/040-meeting-host-authorization.md#maintainer-review-of-2026-12-22)** said FR-039 "stays partly implemented"; the FEAT-07 meeting panel implements it, as the matrix says.
- **[SRS](requirements/SRS.md) (0.28.3)**: the operating context called the API "proposed" and named only JSON, FLAC uploads and polling; it is implemented and also serves the server-sent-events signals of ADR 038. It listed ADR 003's mode-switching rule as still open, which no longer applies with one Smart Mute mode (ADR 042).
- **Versions.** The SRS, the traceability matrix and the thesis README move to 0.28.3. This patch also covers the thesis wording of DOC-11, which changed no scope.

## 2026-12-23 · Twelfth contradiction check (DOC-13)

A further pass after #137 that compared the identifiers in each server table row with the migrations, the OpenAPI enums with the contracts' unions, the README layout and the scripts README with the tree, and the "proposed" and "planned" labels in the API and architecture docs with the code. The identifiers, enums and layout agree. Fixed:

- **[CONTRACT_NOTES](api/CONTRACT_NOTES.md#recorder-presence)** said the Leader and Co-Leader read `GET /meetings/{meetingId}/participants` and that the desktop polls it for the live status panel. The route is for the current Meeting Host only (ADR 040, as the OpenAPI says), the desktop uses it for Finalize & process and the Host handover, and since FEAT-07 the meeting panel reads the roster instead. It also still called the display name "proposed for team approval".
- **CONTRACT_NOTES** labelled partial finalize (Task 3.4) and processing the available audio (FIX-04) "proposed details", and called the coverage gap rule and the rerun mode rules "proposed". All are implemented ([ADR 030](decisions/030-processing-jobs.md)).
- **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md)** said no route writes `transcript_segments`; the worker writes them through `PUT /jobs/{jobId}/stages/synchronizing/lines`. It also called the speech worker "proposed".

## 2026-12-23 · Eleventh contradiction check (DOC-12)

A further pass after #136 that compared the server table list in [DATABASE_DESIGN](architecture/DATABASE_DESIGN.md) with the Drizzle schema and migrations, the desktop journal section with the journal's tables, the CONTRACT_NOTES "Who" column with the OpenAPI `x-authorization`, every repository path the docs name in backticks with the tree, and the GitHub PR and issue templates with the current rules. Fixed:

- **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md#tables-and-keys)**: the tables-and-keys list had no row for `job_input_sessions` (migration 0007, extended by 0013) or `app_presence` (migration 0019), which were described only in prose. Both now have rows with their keys from the migrations. All 33 tables of the schema are now in the list; `audit_events`, which has no table yet, stays listed as Planned.

## 2026-12-23 · Tenth contradiction check (DOC-11)

A further pass after #135 that compared every requirement and ADR link's text with its target, each ADR's own status with the [decision register](decisions/README.md), the UI text that the current guides quote with the desktop and extension copy, and the thesis chapters with the delivery status in the [SRS](requirements/SRS.md). The links, statuses and quoted text agree. Fixed in the [thesis](thesis/README.md):

- Chapters [1](thesis/01-introduction.md) and [7](thesis/07-conclusion.md) still called the system a "desktop/API foundation" whose only demonstration was a "checked desktop-to-API connection", with an "intended" review screen. They now state what is built (capture, upload, processing, review and the task board) and what is not (transcript playback and correction, notifications, the dashboard and project chat). The chapter 5 editorial state in the README now reads "Implementation described from code".
- Chapters [2](thesis/02-literature-review.md) and [3](thesis/03-requirements.md) called the review workflow and the evidence links "planned". Both are implemented (FR-015, FR-029).
- Chapter [6](thesis/06-evaluation.md)'s ADR 037 row said the roster and Start Recording "are Planned". It keeps that as the state of its day and adds that both are now implemented (FR-039, FR-040) and the consent notifications postponed (FR-042).

## 2026-12-23 · Ninth contradiction check (DOC-10)

A further pass after #134 that compared the worker commands and flags named in the docs and scripts with the Python CLIs, the browser extension's manifest with ADR 026, the runtime versions with the config files, each requirement's delivery status with the matrix legend, the FE design notes with the desktop and the error envelopes with the OpenAPI and the API. The commands, manifest, versions and statuses agree. Fixed:

- **[FE-07](design/FE-07-LIVE-RECORDING.md)**'s Superseded note covered only Strict mode. The page also describes **Enable microphone**, Start, Pause, Resume and a withdraw button in the recorder, which the account consent of ADR 037 and the Host's group start (FR-040) removed. The note now says so, and that withdrawal lives in Settings → Privacy & recording.
- **[Health reference](api/health.md)** and the **[OpenAPI](api/openapi.yaml)** description said the stable error `code` belongs to the draft or proposed endpoints. Every implemented route except health returns `APIError` with a `code`. Only the health endpoint's envelope has `error` and `message` alone.

## 2026-12-23 · Eighth contradiction check (DOC-09)

A further pass after #133 that compared every "Migration NNNN adds X" claim with that migration's SQL, the task statuses and extraction types with the contracts, and the button and status labels the guides name with the desktop's own text. The migrations and enumerations agree. Fixed:

- **[LOCAL_TESTING](development/LOCAL_TESTING.md)** told the Host to select **Start group recording** and **Stop group recording**. The buttons were renamed **Start recording** and **Stop recording** on 2026-12-22 (FR-005). Its last step said to finalize in the "leader window"; it now names **Finalize & process** and the Host, who alone finalizes (ADR 040).
- **[TEST_STRATEGY](TEST_STRATEGY.md#automatic-start-recording-fr-040)**: the FR-040 two-laptop check used the old **Start group recording** label.
- **[Development README](development/README.md)** named a **Backend unavailable** status. The desktop shows **Server unavailable**.
- **[TWO_LAPTOP_ACCEPTANCE](development/TWO_LAPTOP_ACCEPTANCE.md)**: the physical script still granted consent at Join and used Start, Pause, Resume and Stop, with no note. It gains a Superseded note that says how to rerun it with account consent, the Host's start and Privacy stop, and points to the current FR-040 check. The script's wording is kept as a record.

## 2026-12-23 · Seventh contradiction check (DOC-08)

A further pass after #132 that compared API and worker failure codes, the README settings table's defaults and bounds, the desktop journal schema version, account security rules (bcrypt cost 12, 24-hour sessions, passwords of 12 characters to 72 bytes), requirement counts and every route the prose names with the code and the OpenAPI. All agree. Fixed:

- **[DEMO_STORY](DEMO_STORY.md)** said only that the repository implements "the desktop and API foundation". It now says which steps are built and which wait for features not built yet (transcript playback and correction, notifications, the dashboard and project chat).

## 2026-12-23 · Sixth contradiction check (DOC-07)

A further pass after #131 that compared the contract's enumerated values, IPC channel names, requirement IDs and database tables with the docs. Requirement IDs (53 in the SRS and the matrix), IPC channels, consent states, omission reasons and the speech languages agree. Fixed:

- **Rerun modes.** The [overview](architecture/overview.md), [SYSTEM_ARCHITECTURE](architecture/SYSTEM_ARCHITECTURE.md), [ADR 030](decisions/030-processing-jobs.md)'s status and the FR-012 evidence row said three reruns; the code and [WORKER_API](api/WORKER_API.md) have four, `include_late_audio` from FIX-04.
- **[DATABASE_DESIGN](architecture/DATABASE_DESIGN.md).** Six PostgreSQL tables had no row: `meeting_recording_windows`, `policy_documents`, `policy_acceptances`, `account_consents`, `audio_storage_identity` and `task_source_items`. `audit_events` read as existing; no migration creates it, so it is marked planned.
- **[OpenAPI](api/openapi.yaml).** `PauseReason` explains that `manual` comes only from an older desktop.

## 0.28.2 · 2026-12-23 · Fifth contradiction check (DOC-06)

A further pass after #130. This one also compared the speech and extraction model chains, the numeric limits and the delivered-work claims with the code. Links, limits and the speech chain agree. Fixed:

- **[Architecture overview](architecture/overview.md).** Its delivery table dated from Task 3.2: manual Start and Stop, upload planned, "no real worker has run", extraction planned. It now describes automatic recording, the upload queue, the job loop and both workers, and lists what is still proposed.
- **[SYSTEM_ARCHITECTURE](architecture/SYSTEM_ARCHITECTURE.md).** The extraction chain named Gemini 2.0 Flash, which [ADR 020](decisions/020-extraction-stage.md) and the code replaced with Google's `gemini-flash-latest` and `gemini-flash-lite-latest` aliases. A TASK approval stores an assignment record; it does not yet notify anyone ([FR-020](requirements/SRS.md#fr-020) is Planned). Task 3.15 is described as delivered.
- **SRS (0.28.2).** The Leader's use cases include reviewing AI suggestions and managing every task, as the Co-Leader's already did and as the code allows. The Host's consent notifications are marked [FR-042](requirements/SRS.md#fr-042), Postponed, shared with the Leader and Co-Leaders. The review delivery bullet no longer says Task 3.15 must still supply outputs.
- **Thesis 04, the development guide and the extraction worker README** no longer describe the workers, Task 2.6 storage or the claim loop as future work.

## 2026-12-23 · Fourth contradiction check (DOC-05)

A further pass after #129 that also compared the ADR register with each ADR, implementation-status claims with the code, repository paths with the tree, and the documented authorization of each API operation with its route gate. Fixed:

- **[ADR register](decisions/README.md).** Twelve rows now name the ADRs that their own banners say amend them (037, 039, 040 or 042).
- **Implementation status.** The [README](../README.md) said AI processing was planned and most API operations were targets; it now lists what is built and what is not. [CONTRACT_NOTES](api/CONTRACT_NOTES.md) called the transcript and summary reads unimplemented although it documents them further down. [ADR 034](decisions/034-leader-orchestrated-recording.md) said nothing in it was implemented; it now names the delivered steps. TRACEABILITY's ADR 034 and ADR 037 introductions no longer call every new behavior Planned, its ADR 040 evidence table separates the implemented task routes from the planned chat and names the panel audience, and its Task 2.5 sentence is dated. [ADR 036](decisions/036-worker-job-loop.md)'s note that results were not built is marked superseded.
- **[GIT_WORKFLOW](development/GIT_WORKFLOW.md)** gives the full paths of the desktop packaging files.

## 2026-12-23 · Third contradiction check (DOC-04)

A further pass after #128 over every Markdown file, the OpenAPI descriptions and the code. Links, anchors, timing constants, environment variables, npm scripts, requirement statuses and the capability table agree. Fixed:

- **Realtime audience.** [CONTRACT_NOTES](api/CONTRACT_NOTES.md) said `attendance` reaches Leaders and Co-Leaders "as `attendance.read` does", a capability that no longer exists. The [OpenAPI](api/openapi.yaml) said `attendance` and `meeting-consent` reach only the current Host, and left `meeting-consent` out of the topic list. The code sends both to the meeting panel's readers: the current Host, the project Leader and every Co-Leader. [ADR 038](decisions/038-realtime-events.md)'s decision row now points to its amendment.
- **[DEMO_STORY](DEMO_STORY.md)** step 5: the meeting Host, not the leader, requests processing.
- **[ADR 040](decisions/040-meeting-host-authorization.md)** no longer calls the retired Live status page "today's".

## 0.28.1 · 2026-12-23 · Re-audit after DOC-02 and approved legal texts (DOC-03)

A second pass over every Markdown file after #124 to #127 were merged, checked against each other and against the code.

- **Checked and consistent.** Every link and anchor; the timing constants the docs quote (presence every 5 s, No signal after 20 s, microphone and app presence stale after 45 s, the 3 s notice grace, 10 s chunks); every environment variable and npm script the docs name; the version lines.
- **Fixed.** [WORKER_API](api/WORKER_API.md) and [SYSTEM_ARCHITECTURE](architecture/SYSTEM_ARCHITECTURE.md) said a project owner or leader reruns or names omissions; the code allows only the current Meeting Host ([ADR 040](decisions/040-meeting-host-authorization.md)). [DATABASE_DESIGN](architecture/DATABASE_DESIGN.md) named an owner trigger, now a Leader one. [DEPLOYMENT](development/DEPLOYMENT.md) called Redis a queue. [TWO_LAPTOP_ACCEPTANCE](development/TWO_LAPTOP_ACCEPTANCE.md) and [DEMO_STORY](DEMO_STORY.md) used the owner role. FR-039 in the SRS (0.28.1), CONTRACT_NOTES, SYSTEM_ARCHITECTURE, DEMO_STORY and DESIGN_SYSTEM named a single Co-Leader where every Co-Leader is meant.
- **Superseded notes added** to TRACEABILITY Task 3.4 and FIX-04, a SYSTEM_ARCHITECTURE delivery paragraph, FE-05, a DEPLOYMENT verification row and the Strict manual acceptance block in TEST_STRATEGY.
- **Legal texts.** DOC-02 (#126) published `terms-v2`, `privacy-v2` and `recording-v3` in migration 0023, live with their placeholders visible; the 0.28.0 entry did not record it. On 2026-12-23 the maintainer filled the placeholders (operator, contact email, minimum age 18, Egyptian law, date), removed two review notes and approved the texts. They are `terms-v3`, `privacy-v3` and `recording-v4`, seeded by migration 0024, and every account is asked to accept them at its next sign-in ([legal texts](legal/README.md), [ADR 037](decisions/037-account-recording-consent.md)).

## 0.28.0 · 2026-12-23 · Documentation contradictions resolved (DOC-02)

A one-off cleanup after the role, Host, consent and recording-control changes of December 2026, so that the living documents state one rule each. The maintainer answered each contradiction on 2026-12-23.

- **Rules now stated everywhere.** Three roles: Leader, Co-Leader and Member, with any number of Co-Leaders and a review grant for a Member ([ADR 039](decisions/039-project-leadership.md)). The current Meeting Host starts and ends a meeting, starts and stops its group recording, and alone reads coverage, names omissions, runs Finalize & process and reruns ([ADR 040](decisions/040-meeting-host-authorization.md)). The Host, the Leader and every Co-Leader see the meeting panel. Tasks belong to the Leader and Co-Leaders. Recording consent is the account's, changed in Settings, and withdrawal is not final. The only recording controls are Privacy stop and Record again. Partial finalize runs with named omissions. Redis carries nothing.
- **FR-042 changed.** Consent-change notifications go to the live meeting's Host and the project's Leader and Co-Leaders, during a live meeting only. The requirement stays Postponed.
- **Updated.**
  - SRS (0.28.0): the delivery paragraph, rewritten to the current state; FR-004's acceptance; FR-042.
  - TRACEABILITY: FR-013 is now Partly implemented, and FR-039, FR-042 and NFR-005 are updated. Stale ADR 034 "Planned" notes are replaced. Dated Task and FIX sections get Superseded notes.
  - README, CONTRACT_NOTES, OpenAPI descriptions, SYSTEM_ARCHITECTURE, TWO_LAPTOP_ACCEPTANCE, the TEST_STRATEGY two-laptop protocol, DESIGN_SYSTEM, AUDIT, FE-03 and thesis 03.
  - ADRs 005, 014, 015, 022, 028, 029, 030, 033, 034, 037, 039 and 040 get banners or notes, and the register row for 033 is updated.
- **Kept as history.** Run logs, earlier changelog entries, ADR decision text and the thesis 05 and 06 chronology keep their words under a Superseded note.
- **AGENTS.md** says that text marked Superseded or Retired records the past and that the rule its note names is the one to follow. [Maintaining affected documents](DOCUMENTATION.md#maintaining-affected-documents) is unchanged.

## 0.27.0 · 2026-12-23 · Smart Mute: Default mode only (DOC-02)

[ADR 042](decisions/042-default-mute-only.md) records the decision to keep one Smart Mute mode. A detected mute pauses and resumes automatically. An unknown check keeps recording and the recorder names it. Strict, Compatibility, the ADR 025 override and `TRACEMATE_RECORDER_MUTE_MODE` are removed. The Features document offers Strict as an option on p. 4, so this is a deviation, and the SRS deviation row says maintainer approval is not recorded. Heartbeats accept only `default`. Recording sessions and stored presence still read `strict` from older recordings, and the desktop journal keeps its `recording_overrides` table and `mute_mode` checks unchanged.

Updated [FR-006](requirements/SRS.md#fr-006), [FR-019](requirements/SRS.md#fr-019), [FR-023](requirements/SRS.md#fr-023) and [FR-024](requirements/SRS.md#fr-024), the mute table and the p. 4 deviation row in the SRS, the FR-019, FR-023 and FR-024 rows in TRACEABILITY and the Smart Mute rule in AGENTS.md. Also updated: README, CONTRACT_NOTES, OpenAPI, SYSTEM_ARCHITECTURE, DATABASE_DESIGN, DEMO_STORY, TWO_LAPTOP_ACCEPTANCE, TEST_STRATEGY and thesis 03 and 06. ADRs 002, 003, 025 and 034 have a Superseded banner, and ADRs 024, 026, 028, 029 and 037 have short notes. The dated run logs, design records and thesis 05 keep their Strict text under a Superseded note.

## 2026-12-23 · Project speech settings in the worker (FR-018)

The speech worker now transcribes each job with its project's speech language and vocabulary ([FR-018](requirements/SRS.md#fr-018)). The job manifest carries the project's current settings, and `TM_SPEECH_LANGUAGE` and `TM_SPEECH_VOCABULARY` apply only when the API sends none. `tm-extract stage` and `summarize` exit with code 4 when no model answered, so the worker prints the public failure code instead of saying that another claim owns the job. Updated: the [worker API](api/WORKER_API.md#manifest), [ADR 036](decisions/036-worker-job-loop.md), [ADR 033](decisions/033-results-persistence.md), the [traceability matrix](requirements/TRACEABILITY.md), the [test strategy](TEST_STRATEGY.md#project-speech-settings-in-the-worker-fr-018-2026-12-23), [chapter 5](thesis/05-implementation.md) and the speech and extraction worker READMEs. The requirements are unchanged, so the baseline stays 0.26.1.

## 0.26.1 · 2026-12-23 · Review page (FR-015)

The desktop gains a **Review** page in the project sidebar for the Leader, the Co-Leaders and Members with a review grant, with the number of suggestions waiting. It lists pending AI suggestions by meeting with their warnings, a possible repeat and the evidence lines, and edits, approves or rejects each with the revision the reviewer saw. An approved task appears on the Tasks page. FR-015 is now **Implemented (not verified on two laptops)**. The [SRS](requirements/SRS.md) Co-Leader row no longer says review waits for the task board, a wording correction, so the baseline becomes 0.26.1. The [traceability matrix](requirements/TRACEABILITY.md), the [contract notes](api/CONTRACT_NOTES.md#tasks-and-the-review-queue-fr-016-fr-030), the [test strategy](TEST_STRATEGY.md#review-page-fr-015-2026-12-23), the [design system](design/DESIGN_SYSTEM.md) and [chapter 5](thesis/05-implementation.md) say so. Hosted CI is Deferred.

## 0.26.0 · 2026-12-23 · Summary language per reader (FR-018, FR-028)

[FR-028](requirements/SRS.md#fr-028) now writes each summary in Arabic and in English, and each user chooses the one they read; the project's summary language of [FR-018](requirements/SRS.md#fr-018) becomes the default for members who have not chosen. The new [ADR 041](decisions/041-summary-language.md) (Proposed) records the rules and amends [ADR 033](decisions/033-results-persistence.md). Migration 0022 adds the language to the summary keys, marks each existing summary as the main one and adds `user_preferences`. The summary read takes a `language`, `PUT /api/v1/users/me/summary-language` saves the choice, the worker publishes both languages, and the Results page has a switch. Updated: the [decision register](decisions/README.md), the [OpenAPI contract](api/openapi.yaml), the [contract notes](api/CONTRACT_NOTES.md), the [worker API](api/WORKER_API.md#publishing-the-summary), the [database design](architecture/DATABASE_DESIGN.md), the [traceability matrix](requirements/TRACEABILITY.md#summary-language-per-reader-unassigned), the [test strategy](TEST_STRATEGY.md#summary-language-per-reader-unassigned-2026-12-23), the [design system](design/DESIGN_SYSTEM.md), the extraction worker README and [chapter 5](thesis/05-implementation.md). The changed requirement wording and migration 0022 await the maintainer's approval in the PR. Not run with a real model or in Electron. Hosted CI is Deferred.

## 2026-12-23 · Tasks page (FR-016, FR-030)

The desktop gains a **Tasks** page in the project sidebar for every member. It shows a board with one column per status, Cancelled only with **Show cancelled**, the **My tasks** filter and an **Overdue** badge. The Leader and Co-Leaders create and edit tasks there; a Member changes only the status of their own task, with an optional note; each task's details list its history. The page refreshes when another device changes a task. The maintainer tried a list grouped by status and this board in the running app and kept the board. FR-016 and FR-030 are now **Implemented (not verified on two laptops)**; approving suggestions on the desktop comes with the Review page. The [traceability matrix](requirements/TRACEABILITY.md), the [test strategy](TEST_STRATEGY.md#tasks-page-fr-016-fr-030-2026-12-23), the [design system](design/DESIGN_SYSTEM.md) and [chapter 5](thesis/05-implementation.md) say so. The requirements are unchanged, so the baseline stays 0.25.0. Hosted CI is Deferred.

## 0.25.0 · 2026-12-23 · Task API and review queue (FR-016, FR-030)

The API now serves the task board. [FR-016](requirements/SRS.md#fr-016) and [FR-030](requirements/SRS.md#fr-030) state the maintainer's decision of 2026-12-22: a Member changes only the status of a task assigned to them, with an optional note, and cannot cancel it or reopen a cancelled one; the Leader and every Co-Leader create tasks by hand and change any task; priority is Low, Medium or High. Migration 0021 adds the append-only `task_changes` history and each task's creation time and creator, and changes no row. New routes list, create and change tasks, read a task's history, and list a project's pending suggestions to its reviewers, the first route the desktop Review page needs. Member reads carry `canReview`, and the realtime stream gains `tasks` and `reviews`. [ADR 039](decisions/039-project-leadership.md#task-management-2026-12-22), [ADR 038](decisions/038-realtime-events.md#tasks-and-reviews-2026-12-23), the [OpenAPI contract](api/openapi.yaml), the [contract notes](api/CONTRACT_NOTES.md#tasks-and-the-review-queue-fr-016-fr-030), the [database design](architecture/DATABASE_DESIGN.md), the [traceability matrix](requirements/TRACEABILITY.md), the [test strategy](TEST_STRATEGY.md#task-api-and-review-queue-fr-016-fr-030-2026-12-23) and [chapter 5](thesis/05-implementation.md) say so. FR-016 and FR-030 stay **Partly implemented** until the desktop pages land. Migration 0021 awaits the maintainer's approval in the PR. Hosted CI is Deferred.

## 2026-12-22 · New meeting starts at once (FR-005)

**New meeting** no longer schedules. Its dialog asks only for a title; the desktop creates the meeting with the current time, starts it with its creator as Host and opens the live room, as the maintainer asked on 2026-12-22. Group recording stays a separate Host press under [ADR 040](decisions/040-meeting-host-authorization.md), and a meeting scheduled earlier still starts from its room. The room of a meeting started at once shows no Scheduled date. At the maintainer's request the Host's buttons now read **Start recording** and **Stop recording** instead of Start and Stop group recording, and the room's text follows; earlier records keep the old label. The same change replaces copy left from before FR-040: the start confirmation no longer says each person chooses whether to record, and a member whose account has not agreed is pointed to Privacy & recording. The [traceability matrix](requirements/TRACEABILITY.md#fe-06--meetings-and-consent), the [test strategy](TEST_STRATEGY.md#start-a-meeting-at-once-fr-005-2026-12-22), the [FE-06 record](design/FE-06-MEETINGS-CONSENT.md), the [design system](design/DESIGN_SYSTEM.md), the [demo story](DEMO_STORY.md), the `createMeeting` description in [OpenAPI](api/openapi.yaml) and [chapter 5](thesis/05-implementation.md) say so. [FR-005](requirements/SRS.md#fr-005) already allowed this, so no requirement wording changes and the baseline stays 0.24.0. Hosted CI is Deferred.

## 2026-12-22 · Consent only in Settings (FR-008)

The meeting room no longer offers **Withdraw recording consent** or **Agree to recording**. It shows the state in words, the notice and a link to Privacy & recording, which leads back to the meeting, as [FR-008](requirements/SRS.md#fr-008) and [ADR 037](decisions/037-account-recording-consent.md) decision C1 already required; the maintainer confirmed it on 2026-12-22. ADR 037's FEAT-03 delivery note, the [design system](design/DESIGN_SYSTEM.md), the FR-008 row of the [traceability matrix](requirements/TRACEABILITY.md#account-recording-consent-adr-037), the [test strategy](TEST_STRATEGY.md#consent-only-in-settings-fr-008-2026-12-22) and [chapter 5](thesis/05-implementation.md) say so. The acceptance runner's Electron smoke, which still pressed the Enable microphone button FR-040 removed, is rewritten. No requirement wording changes, so the baseline stays 0.24.0. Hosted CI is Deferred.

## 0.24.0 · 2026-12-22 · Several Co-Leaders (FR-043)

[FR-043](requirements/SRS.md#fr-043) now allows any number of Co-Leaders, as the maintainer decided on 2026-12-22; a project still has exactly one Leader, and only the Leader appoints or demotes Co-Leaders. Migration 0020 drops the Co-Leader unique index and changes no row; the API no longer answers `409 co_leader_exists`. The SRS actors table and FR-043 row, the [traceability matrix](requirements/TRACEABILITY.md), [ADR 039](decisions/039-project-leadership.md#several-co-leaders-2026-12-22), the [OpenAPI contract](api/openapi.yaml), the [contract notes](api/CONTRACT_NOTES.md), the [database design](architecture/DATABASE_DESIGN.md), the [test strategy](TEST_STRATEGY.md#several-co-leaders-fr-043-2026-12-22) and thesis chapters [3](thesis/03-requirements.md), [4](thesis/04-system-design.md) and [5](thesis/05-implementation.md) say so. Migration 0020 awaits the maintainer's approval in the PR. Not verified on two laptops; hosted CI is Deferred.

## 0.23.0 · 2026-12-22 · Automatic start recording and the privacy hold (FR-040)

[FR-040](requirements/SRS.md#fr-040) is **Implemented**: the Host's one press of Start group recording starts every joined desktop whose account consents, including a late joiner and a reopened room, with no action by its participant. Enable microphone, Start, Pause, Resume, Keep paused and Stay paused are removed, and with them manual Pause, which the maintainer ruled out on 2026-12-22. The participant has **Privacy stop**, then **Record again**, and **Try again** after an interruption. The privacy stop's hold is durable, as [FR-008](requirements/SRS.md#fr-008) and [ADR 034](decisions/034-leader-orchestrated-recording.md#privacy-stop-and-privacy-hold) require: local journal schema 9 keeps it per server, account and meeting, through a new group window, a microphone change and a restart. A microphone change while recording saves the session and starts a new one on the new device. The SRS scope paragraph, the FR-040, FR-008 and FR-009 rows of the [traceability matrix](requirements/TRACEABILITY.md#account-recording-consent-adr-037) and the [agent instructions](../AGENTS.md) say so. [ADR 040](decisions/040-meeting-host-authorization.md#start-recording-with-no-participant-action-fr-040-2026-12-22) records the delivery, and ADRs [037](decisions/037-account-recording-consent.md), [034](decisions/034-leader-orchestrated-recording.md#delivery-plan), [022](decisions/022-recorder-core.md) and [010](decisions/010-clock-alignment.md) note it. Updated: [database design](architecture/DATABASE_DESIGN.md), [test strategy](TEST_STRATEGY.md#automatic-start-recording-fr-040), [design system](design/DESIGN_SYSTEM.md), [demo story](DEMO_STORY.md), [local testing](development/LOCAL_TESTING.md) and the thesis ([chapter 5](thesis/05-implementation.md), [chapter 6](thesis/06-evaluation.md)). No API route or server migration changes. Evidence: automated suites, the database suites on Windows and in a Linux container, and one Electron run on Windows with real microphones; not verified on two laptops. Hosted CI is Deferred.

## 0.22.0 · 2026-12-22 · Co-Leader panel and emergency Host takeover (FEAT-08)

The maintainer gave the Co-Leader four powers that a Member lacks on 2026-12-22. This change delivers two. The Co-Leader sees the meeting panel ([FR-039](requirements/SRS.md#fr-039)), and the new [FR-045](requirements/SRS.md#fr-045) lets a joined Leader or Co-Leader take over hosting, only from a Host whose TraceMate is closed, signed out on every device or silent for 45 seconds. Only the Host changes: the group recording window, recording sessions, consent and history stay. Reviewing AI suggestions and managing every task come with the task board. The SRS actors table, the FR-039 row and the approved deviations name the Co-Leader. [ADR 040](decisions/040-meeting-host-authorization.md#co-leader-meeting-powers-feat-08-2026-12-22) records the maintainer's condition, app presence per launch (migration 0019), the takeover rules and errors, and the permission rows; [ADR 039](decisions/039-project-leadership.md) and [ADR 038](decisions/038-realtime-events.md) note the change. Updated: [contract notes](api/CONTRACT_NOTES.md#app-presence-and-host-takeover-feat-08), [database design](architecture/DATABASE_DESIGN.md), [test strategy](TEST_STRATEGY.md#co-leader-panel-and-host-takeover-feat-08), [design system](design/DESIGN_SYSTEM.md), the [decision register](decisions/README.md) and the thesis ([chapter 5](thesis/05-implementation.md), [chapter 6](thesis/06-evaluation.md)). Evidence: automated API and desktop suites, the recording suites in a Linux container and one Electron run on Windows; not verified on two laptops. Migration 0019 awaits the maintainer's approval in the PR.

## 2026-12-22 · Zoom Desktop Smart Mute on Windows (FR-023)

This entry records a development-only Windows Zoom Desktop check. It reads the MSAA name of Zoom's own toolbar mic button, because UI Automation exposed no names on the tested version. The changes are:

- [ADR 002](decisions/002-mute-observations.md#zoom-desktop-accessibility-prototype-windows) marks the Windows Zoom Desktop cell **Implemented (development only)**. It adds the selectors, the binding, the timing and the live evidence from Zoom Workplace 7.2.5 on Windows 10, and updates its risks.
- [Traceability](requirements/TRACEABILITY.md#zoom-desktop-smart-mute--macos-and-windows-development-prototypes) covers both prototypes.
- The [test strategy](TEST_STRATEGY.md#zoom-desktop-on-windows-development-prototype) records the procedure and results, and its platform count now includes both Zoom Desktop cells.

No requirement wording changes, so the baseline stays 0.21.0. The macOS checks for this change are Blocked because no Mac is available. Hosted CI is Deferred.

## 0.21.0 · 2026-12-22 · Meeting panel (FEAT-07)

[FR-039](requirements/SRS.md#fr-039) is **Implemented**: the meeting Host and the project Leader see every project member in a panel beside the live meeting room, with attendance, account consent, microphone readiness and recorder state, and the separate Live status page is retired. FR-039's acceptance text no longer says a Leader who joins can read only their own state, which contradicted the Leader's panel, and says that a member who has not joined shows attendance and consent only. [ADR 040](decisions/040-meeting-host-authorization.md#meeting-panel-as-delivered-feat-07-2026-12-22) records the roster and microphone routes, migration 0018 and the wider realtime audience, amending [ADR 038](decisions/038-realtime-events.md) and noting the retired page in [ADR 029](decisions/029-leader-live-status.md); [ADR 037](decisions/037-account-recording-consent.md#delivery-plan) marks the side panel step delivered. Updated: [contract notes](api/CONTRACT_NOTES.md#meeting-panel-feat-07), [database design](architecture/DATABASE_DESIGN.md), [system architecture](architecture/SYSTEM_ARCHITECTURE.md), [test strategy](TEST_STRATEGY.md#meeting-panel-feat-07), [design system](design/DESIGN_SYSTEM.md), [demo story](DEMO_STORY.md) and the thesis ([chapter 5](thesis/05-implementation.md), [chapter 6](thesis/06-evaluation.md)). Links to the deleted page and its tests now point to their last version on `dev`. Evidence: automated API and desktop suites and one Electron run on Windows; not verified on two laptops. Migration 0018 awaits the maintainer's approval in the PR.

## 0.20.0 · 2026-12-22 · Status check against the code (DOC-01)

Checked each item of the maintainer's December plan against the code on `dev` and fixed the documents that disagreed with it. [FR-039](requirements/SRS.md#fr-039) and [FR-040](requirements/SRS.md#fr-040) are rewritten to the maintainer's decision of 2026-12-22: the Host's panel lists every project member and the project Leader sees it too, and starting group recording needs no participant action. The Host keeps Stop group recording. Both are now **Partly implemented**, because ADR 040 delivered a Live status page for joined participants only and still requires Enable microphone. Records the maintainer's decision that only the Leader removes members and no one leaves a project on their own (FR-044). Marks FR-044 Implemented, FR-042 (FEAT-04) postponed, project chat (FR-031 to FR-033) postponed to phase 2, and corrects FR-016 to Partly implemented: the code has no task route. Merges the two drifting copies of the [ADR 034 matrix](requirements/TRACEABILITY.md#leader-orchestrated-recording-adr-034) into one and gives FR-039 and FR-040 their missing Delivery cell. Updates the [ADR 037 delivery status](decisions/037-account-recording-consent.md#delivery-plan), adds a [maintainer review](decisions/040-meeting-host-authorization.md#maintainer-review-of-2026-12-22) to ADR 040, adds ADR 040 to the [decision register](decisions/README.md) and corrects `AGENTS.md`. Documentation only; the requirement changes were approved by the maintainer on 2026-12-22.

## Development platform verification amendment

The [development platform verification policy](development/GIT_WORKFLOW.md#development-platform-verification) allows eligible PRs to `dev` to defer unavailable Windows and paired hardware checks with explicit maintainer acknowledgment. The [tracker](development/CROSS_PLATFORM_VERIFICATION.md) carries outstanding checks into promotion and release. The effective date is the merge date of the approved amendment PR. Its maintainer approval and merge record document adoption.

## 2026-12-20 · Local testing on one Mac (unassigned)

Adds the [local testing guide](development/LOCAL_TESTING.md) for `scripts/dev/tm.sh`, which starts the disposable development stack and opens one desktop window per participant, each with its own profile. Linked it from the [development notes](development/README.md) and the [scripts README](../scripts/README.md). No product behavior, requirement or contract changes.

## 2026-12-17 · Summary publishing (unassigned)

Delivers the summary half of [ADR 033](decisions/033-results-persistence.md#summary-publishing-unassigned): the worker route `PUT /jobs/{jobId}/stages/summarizing/summary` stores the summary, completing the summarizing stage seals it, `tm-extract summarize` writes and publishes it, and the speech worker runs that command for the stage. R13 withholds a summary offered after a withdrawal. Updated the [worker API](api/WORKER_API.md#publishing-the-summary), [ADR 036](decisions/036-worker-job-loop.md) (the stage table, the new `summary_failed` code, and its open item on the summarizing stage is closed), [traceability](requirements/TRACEABILITY.md#summary-publishing-unassigned) (FR-017 Partly implemented), the [test strategy](TEST_STRATEGY.md#summary-publishing-unassigned) and the worker READMEs. No requirement wording changes and no migration. Hosted CI is Deferred.

## 0.19.0 · 2026-12-20 · Project leadership

[ADR 039](decisions/039-project-leadership.md) replaces Owner, Leader, Reviewer and Member with Leader, Co-Leader and Member and preserves existing project review grants. It updates FR-004, FR-005, FR-011, FR-015, FR-016, FR-039, FR-040 and FR-042 and adds [FR-043](requirements/SRS.md#fr-043) and [FR-044](requirements/SRS.md#fr-044). The [test strategy](TEST_STRATEGY.md#project-leadership-adr-039) describes the acceptance scope. The approved product scope is recorded in the role redesign task and delivered through [PR #104](https://github.com/Meeting-Trace-b013/TraceMate/pull/104). Project history deletion remains a retention decision.

## 0.18.0 · 2026-12-17 · Account consent on the desktop (FEAT-03)

Completes FEAT-03 of [ADR 037](decisions/037-account-recording-consent.md#feat-03-desktop-part-as-delivered-2026-12-17). The desktop drops the per-meeting consent card and adds Settings → Privacy & recording and a consent step in the meeting room. Joining copies the account's consent into the meeting, the participant consent and notice routes are retired, and every consent change shows at once. The maintainer's [amendment](decisions/037-account-recording-consent.md#amendment-one-recording-across-consent-windows-2026-12-17) keeps one recording per person and meeting across a withdrawal and a new grant. Requirements baseline 0.18.0 rewrites [FR-008](requirements/SRS.md#fr-008) and the FR-041 check for it. Updated [ADR 027](decisions/027-upload-queue.md#amended-by-adr-037) (the upload queue no longer checks consent, a withdrawal no longer holds uploads, local journal schema v8), the notes of ADR [015](decisions/015-meetings-and-consent.md), [018](decisions/018-audio-chunk-intake.md), [030](decisions/030-processing-jobs.md#amended-by-adr-037), [034](decisions/034-leader-orchestrated-recording.md#amended-by-adr-037) and [038](decisions/038-realtime-events.md), the [decision register](decisions/README.md), [OpenAPI](api/openapi.yaml), the [contract notes](api/CONTRACT_NOTES.md), the [database design](architecture/DATABASE_DESIGN.md), the [design system](design/DESIGN_SYSTEM.md) and [FE-06](design/FE-06-MEETINGS-CONSENT.md), [traceability](requirements/TRACEABILITY.md#account-recording-consent-adr-037) (FR-006 and FR-007 Implemented, FR-008 and FR-041 Partly implemented), the [test strategy](TEST_STRATEGY.md#account-consent-on-the-desktop-feat-03) and thesis chapters [5](thesis/05-implementation.md) and [6](thesis/06-evaluation.md#manual-testing-findings-and-fixes), with the defects found while building it. **Approved by the maintainer on 2026-12-17 in this PR:** the retired routes, the Settings and meeting-room wording, the v8 upgrade's data changes (held decisions become withdrawals, a held decline included, and blocked uploads are released) and the macOS acknowledgment (no Mac is available).

## 0.17.3 · 2026-12-16 · Account consent in Settings, server part (FEAT-02 and FEAT-03)

Delivers the server part of [ADR 037](decisions/037-account-recording-consent.md#feat-02-and-feat-03-server-part-as-delivered-2026-12-16), split from the desktop part on the maintainer's instruction. New routes read, grant and withdraw the account's recording consent; each change reaches the meeting records as the account and sends a `consent` signal to the account's own devices. Uploads and seals are judged by the consent window of their session, so audio recorded before a withdrawal is kept and processed, and a grant again opens a linked session. Migration 0015 adds `consent_records.source` and `recording_sessions.continues_session_id` and replaces the migration 0011 transcript rule, **which needs approval in this PR**. Updated [OpenAPI](api/openapi.yaml), the [contract notes](api/CONTRACT_NOTES.md), the [database design](architecture/DATABASE_DESIGN.md), the amendment notes of [ADR 018](decisions/018-audio-chunk-intake.md), [030](decisions/030-processing-jobs.md#amended-by-adr-037), [033](decisions/033-results-persistence.md#amended-by-adr-037) and [038](decisions/038-realtime-events.md), [traceability](requirements/TRACEABILITY.md#account-recording-consent-adr-037) (FR-008 and FR-041 Partly implemented), the [test strategy](TEST_STRATEGY.md#account-consent-in-settings-server-part-feat-02-and-feat-03) and thesis chapters [5](thesis/05-implementation.md) and [6](thesis/06-evaluation.md#manual-testing-findings-and-fixes), including a defect found while designing it. No requirement wording changes. The desktop is unchanged and keeps working: granting at join and the retirement of the participant consent route ship with the desktop PR.

## 0.17.2 · 2026-12-16 · Audio tests on a Windows machine (FIX-09)

Records [FIX-09](requirements/TRACEABILITY.md#fix-09--audio-tests-on-a-windows-machine). The API's audio volume stays POSIX only, as the maintainer decided on 2026-12-16: [ADR 018](decisions/018-audio-chunk-intake.md#storage-and-crash-recovery) gains a note that the API refuses the volume on Windows and runs there in Docker, and the [development guide](development/README.md#run-audio-chunk-intake) says so. The 25 database tests that failed on every Windows run now skip there and run in a Linux container started by the Windows acceptance runner, which also allows the native database suite 25 minutes instead of 10 after it reached the old limit. [TEST_STRATEGY](TEST_STRATEGY.md#audio-tests-on-a-windows-machine-fix-09) and thesis chapters [5](thesis/05-implementation.md) and [6](thesis/06-evaluation.md#manual-testing-findings-and-fixes) record the change. No requirement wording changes. Hosted CI is Deferred, as for the earlier steps.

## 0.17.1 · 2026-12-16 · Acceptance at registration and sign-in (FEAT-01)

Delivers the first step of [ADR 037](decisions/037-account-recording-consent.md): the Terms of Service, the Privacy Policy and the recording consent are accepted as three separate, un-ticked choices when an account is created, and an account that already existed answers them once at its next sign-in. The prompt returns only when a text changes. [FR-003](requirements/SRS.md#fr-003) is **Implemented**, not yet Verified on physical devices, in the [traceability matrix](requirements/TRACEABILITY.md#account-recording-consent-adr-037). No requirement wording changes, so the baseline moves by a patch. The ADR gains a [delivery section](decisions/037-account-recording-consent.md#feat-01-as-delivered-2026-12-16) (a `declined` answer, the rule for what the seed holds, the routes). [TEST_STRATEGY](TEST_STRATEGY.md#policy-acceptance-feat-01) records the checks and a real Electron run, and thesis chapters [5](thesis/05-implementation.md) and [6](thesis/06-evaluation.md#manual-testing-findings-and-fixes) record the work and one defect found while testing it. The legal wording is seeded as approved, with the placeholders still to fill. Hosted CI is Deferred and macOS is Blocked, as for the earlier steps.

## 0.17.0 · 2026-12-16 · Account-level recording consent (ADR 037)

Proposes [ADR 037](decisions/037-account-recording-consent.md), which moves recording consent from each meeting to the account: given at registration and at the next sign-in, managed in Settings → Privacy & Recording, written into each meeting's record by the server, reversible, and keeping audio recorded before a withdrawal. It fills the gap left when ADR 038 took the next number. The maintainer's decisions of 2026-12-15 (C1 to C6) and their answers of 2026-12-16 are recorded as decided: recording consent is required at registration (C8), there is no per-meeting opt-out (C11), the ADR 007 retention figures and the roster visibility are confirmed. The rest are design choices confirmed in the implementing PRs. [ADR 015](decisions/015-meetings-and-consent.md), [018](decisions/018-audio-chunk-intake.md), [027](decisions/027-upload-queue.md), [030](decisions/030-processing-jobs.md), [033](decisions/033-results-persistence.md) and [034](decisions/034-leader-orchestrated-recording.md) gain "Amended by ADR 037" notes, [ADR 038](decisions/038-realtime-events.md) links it and [ADR 014](decisions/014-project-authorization.md) notes the roster. The SRS baseline becomes 0.17.0: [FR-003](requirements/SRS.md#fr-003), [FR-005](requirements/SRS.md#fr-005) to [FR-009](requirements/SRS.md#fr-009), [FR-039](requirements/SRS.md#fr-039) and [FR-040](requirements/SRS.md#fr-040) are reworded, [FR-041](requirements/SRS.md#fr-041) and [FR-042](requirements/SRS.md#fr-042) are new, and the deviation table gains the p. 3 join-with-consent row. The [traceability matrix](requirements/TRACEABILITY.md#account-recording-consent-adr-037) marks each as Planned and notes a duplicated table that was already there. New [legal texts](legal/README.md) of the Terms of Service, Privacy Policy and recording consent have the maintainer's approval of their wording (2026-12-16) with the placeholders still to fill, and `AGENTS.md` notes that its rule on account acceptance gives way to ADR 037 once approved and delivered. Thesis chapters 3 to 6 are updated. **Documentation only: no code, database or API changed, and the maintainer approved the ADR's decisions and the legal wording on 2026-12-16.**

## 2026-12-16 · FIX-07 changes appear as they happen

Adds [ADR 038](decisions/038-realtime-events.md), the realtime event stream, and registers it in the [decision register](decisions/README.md). ADR 037 is reserved for the consent redesign and is not written yet, so the numbers skip it on purpose. Added `GET /api/v1/events` to [OpenAPI](api/openapi.yaml) and the [contract notes](api/CONTRACT_NOTES.md#realtime-events-fix-07). [ADR 029](decisions/029-leader-live-status.md#realtime-signals-fix-07) gains a section on the Live status poke and its "Not instant yet" item now points to it. [ADR 014](decisions/014-project-authorization.md) notes that the stream adds no capability and follows the table, and that member removal is still open. Updated the SRS delivery note, [traceability](requirements/TRACEABILITY.md#fix-07--changes-appear-as-they-happen), the [test strategy](TEST_STRATEGY.md#realtime-updates-fix-07) (new record) and the thesis implementation and evaluation chapters, including the finding that the product has no member-removal feature.

## 2026-12-16 · FIX-08 processing details for owners and leaders only

Closes the ADR 030 privacy follow-up, decided by the maintainer: only owners and leaders see who was left out of a processing job and whose audio has gaps. [ADR 030](decisions/030-processing-jobs.md#who-can-see-the-omissions) rewrites "Who can see the omissions" and drops the open item; [ADR 014](decisions/014-project-authorization.md) notes that the job and summary reads use `recordings.readCoverage` for those lists without a new capability. Updated the [contract notes](api/CONTRACT_NOTES.md#processing-jobs-and-finalize) and the OpenAPI field descriptions (no shape change), the SRS delivery note, [traceability](requirements/TRACEABILITY.md#fix-08--processing-details-for-owners-and-leaders-only), the [test strategy](TEST_STRATEGY.md#processing-details-for-owners-and-leaders-only-fix-08) and the thesis implementation and evaluation chapters. No migration. Implemented, not Verified on physical devices; FR-011 does not change status.

## 2026-12-16 · Development worker in the quick stack

The development Compose overlay gains a `worker` service and `npm run deploy:quick -- up` starts it, so a finalized meeting is processed without running the worker by hand. It is for the disposable development stack only and does not change [ADR 036](decisions/036-worker-job-loop.md), whose production `workers` profile stays undone. Updated the [deployment guide](development/DEPLOYMENT.md) and the [speech worker README](../services/speech-worker/README.md). No API, contract or migration changes.

## 2026-12-16 · FIX-06 Live status for owners and leaders only

Records the second fix from the December manual testing. The server already kept Live status to owners and leaders. The desktop kept the role read with the project list, so a leader demoted to member still saw Live status. [ADR 029](decisions/029-leader-live-status.md#role-changes-fix-06) gains a section on reading the role again and dropping rows when the view is refused. Updated the SRS delivery note, [traceability](requirements/TRACEABILITY.md#fix-06--live-status-for-owners-and-leaders-only), the [test strategy](TEST_STRATEGY.md#live-status-for-owners-and-leaders-only-fix-06) and the thesis implementation and evaluation chapters. Also adds the missing blank line after the FIX-05 entry, and repairs the [ADR 014](decisions/014-project-authorization.md) capability tables. Merging FIX-05 with the results read routes had left a second copy of the review rows, with the results paragraph inside the table as a row, which also failed `format:check` on `dev`. No API contract, capability or migration changes. Implemented, not Verified on physical devices; FR-019 does not change status. Requested by the team after manual testing.

## 2026-12-16 · FIX-05 leader-only meeting start

Records the first fix from the December manual testing. Only the leader starts a meeting, as [FR-005](requirements/SRS.md#fr-005) states. [ADR 014](decisions/014-project-authorization.md) gains the `meetings.start` capability; [ADR 015](decisions/015-meetings-and-consent.md#amended-by-fix-05) and [ADR 034](decisions/034-leader-orchestrated-recording.md#leader-flow) are amended. Updated the SRS delivery note and owner role, the [contract notes](api/CONTRACT_NOTES.md#meetings-and-consent), OpenAPI, the FE-06 design record, [traceability](requirements/TRACEABILITY.md#fix-05--leader-only-meeting-start), the [test strategy](TEST_STRATEGY.md#leader-only-meeting-start-fix-05) (new record, and four older PowerShell procedures now start meetings with a leader account) and the thesis implementation and evaluation chapters, which gain a section for manual testing findings. Implemented, not Verified on physical devices; FR-005 does not change status. Requested by the team after manual testing.

## 2026-12-15 · Deadlines with a spoken day and a weekday

In the NOVA STREET meeting test the transcript read "يوم الخميس 17 سبتمبر" for 17 December. The deadline code used only the weekday, so the task got 17 December with no flag and the wrong month was hidden from the reviewer. A named date is now read before the weekday, and when the two disagree the item gets no date and `deadline_unresolved`. Days spoken in words before a month name ("سبعتاشر ديسمبر", "ثمانية عشر ديسمبر", "واحد وعشرين ديسمبر") are read as that date; "قبل يوم عشرين ديسمبر" was unresolved before. The extraction worker README deadline table and the [traceability matrix](requirements/TRACEABILITY.md) describe it, and the [date tests](../services/extraction-worker/tests/test_dates.py) cover both. Extraction worker 0.1.2.

## 2026-12-15 · Cohere resends a chunk after a dropped connection

On a real meeting track one dropped connection to Cohere moved the rest of a five-minute window to Groq, whose transcript was much worse. The Cohere engine now resends the same chunk after 5 and 15 seconds on a network error or a 5xx answer before the chain moves on. [ADR 032](decisions/032-cohere-speech-engine.md) and the [traceability matrix](requirements/TRACEABILITY.md) describe it, and the [Cohere tests](../services/speech-worker/tests/test_cohere.py) cover the resend and the final failure. Speech worker 0.4.1. Wording fix in the speech worker README.

## 0.16.0 · 2026-12-15 · Speech model benchmark and Cohere-first chain (Task 2.17)

Records the first speech model benchmark: two read recordings of a fictional NOVA STREET meeting script by one team member (955 reference words, the script text as reference), each engine alone through the speech stage. Cohere `cohere-transcribe-2.0` scored 9.2% WER, Cohere's Arabic model 15.1%, Groq `whisper-large-v3-turbo` in auto mode with hints 32.5% and `whisper-large-v3` 42.3%. [ADR 032](decisions/032-cohere-speech-engine.md) is Accepted with a new benchmark section and `cohere-transcribe-2.0` as the default Cohere model. The default chain becomes Cohere, Groq turbo, Groq `whisper-large-v3`, then local Whisper, and an engine without its key is skipped. [ADR 031](decisions/031-speech-language-approach.md) gains the language-mode repeat. [FR-027](requirements/SRS.md#fr-027), the [SRS deviations note](requirements/SRS.md#approved-deviations-from-features), the [system architecture](architecture/SYSTEM_ARCHITECTURE.md), [ADR 013](decisions/013-speech-stage.md), [ADR 036](decisions/036-worker-job-loop.md) W8, the [decision register](decisions/README.md), the [traceability matrix](requirements/TRACEABILITY.md#task-217--speech-model-benchmark), the [test strategy](TEST_STRATEGY.md), the [two-laptop acceptance table](development/TWO_LAPTOP_ACCEPTANCE.md), [thesis chapter 6](thesis/06-evaluation.md) and the speech worker README name the new order. The team member who owns the AI work approved the change; maintainer approval of the deviation from the Features chain is not recorded. Results on a consented set of natural meeting tracks remain pending.

## 2026-12-15 · FIX-01, FIX-02 and FIX-04 acceptance fixes

Records three fixes from the cross-network run. [ADR 030](decisions/030-processing-jobs.md#processing-the-audio-a-participant-has-fix-04) gains a section on processing the audio a participant has, with migration 0013 and the `include_late_audio` rerun, proposed for team approval. The [decision register](decisions/README.md), the [contract notes](api/CONTRACT_NOTES.md#processing-jobs-and-finalize), OpenAPI, the [worker API](api/WORKER_API.md#manifest), the [database design](architecture/DATABASE_DESIGN.md), the design notes for the recorder console, the [test strategy](TEST_STRATEGY.md#acceptance-fixes-fix-01-fix-02-and-fix-04) and [traceability](requirements/TRACEABILITY.md#fix-04--processing-the-audio-a-participant-has) are updated. Implemented, not Verified on two physical devices; no requirement changes status.

## 2026-12-15 · FIX-03 remote recording stop and final chunk

Records the confirmed root cause of the missing final chunk from the cross-network run and the desktop fix: [ADR 024](decisions/024-recording-lifecycle.md#meeting-end-and-the-final-chunk-fix-03) (new section), the [ADR 010](decisions/010-clock-alignment.md) chunk-end limit, `meetingEndedAt` in the [contract notes](api/CONTRACT_NOTES.md#meetings-and-consent) and OpenAPI, the [test strategy](TEST_STRATEGY.md#remote-stop-at-meeting-end-fix-03) with the manual macOS and Windows procedure, and [traceability](requirements/TRACEABILITY.md#fix-03--remote-stop-and-final-chunk-at-meeting-end). Implemented, not Verified on two physical devices. No requirement text changes.

## 0.15.0 · 2026-12-15 · Worker job loop and transcript publishing (Task 3.11)

Adds [ADR 036](decisions/036-worker-job-loop.md), Proposed: `tm-speech work` claims processing jobs through the private worker API and runs the six stages, and the new worker route `PUT /stages/synchronizing/lines` publishes the timeline's lines, which completing the synchronizing stage seals. The route withholds lines of a participant whose consent is no longer granted with only a count, takes the speaker name from the participant, replaces staging lines on a retry and makes a later claim publish again before the seal. The speech chain is the FR-027 default (Groq `whisper-large-v3`, Groq `whisper-large-v3-turbo`, local Faster-Whisper); ADR 032's Cohere-first chain stays Proposed. A worker-side guard refuses Groq or Cohere without `--allow-providers` until the consent notice names them (ADR 030, D7); the notice and the API-side refusal remain open. [FR-012](requirements/SRS.md#fr-012) moves from fake-worker-only to a synthetic run; [FR-013](requirements/SRS.md#fr-013) and [FR-027](requirements/SRS.md#fr-027) gain evidence. Updated the [worker API](api/WORKER_API.md), [ADR 033](decisions/033-results-persistence.md#transcript-publishing-task-311) (transcript publishing implemented), ADRs 010, 013, 030 and 035, the decision register, the [traceability section](requirements/TRACEABILITY.md#task-311--worker-job-loop-and-transcript-publishing), the [test strategy](TEST_STRATEGY.md#worker-job-loop-and-transcript-publishing-task-311) and the [speech worker README](../services/speech-worker/README.md#run-processing-jobs-task-311). Evidence is automated tests on synthetic data and one manual run on the Docker development stack with synthetic tones; no real meeting recording has run. Summary publishing, the read routes, rerun carry-over and the per-project speech language remain open. Requirements baseline and thesis collection 0.15.0. Team approval is not recorded.

## 0.14.0 · 2026-12-15 · Extraction publishing and duplicate-task links (Tasks 3.15 and 3.17)

Adds [ADR 035](decisions/035-extraction-publishing-and-duplicates.md), Proposed: the worker transcript read and item publishing routes, the items seal, field mapping, safe retries and the "same task" rule, with duplicates linked for review rather than merged. [FR-014](requirements/SRS.md#fr-014) and [FR-016](requirements/SRS.md#fr-016) gain pipeline evidence and [FR-029](requirements/SRS.md#fr-029) moves from Planned to Implemented for duplicate-task suggestions; progress suggestions stay planned. The [traceability section](requirements/TRACEABILITY.md#tasks-315-and-317--extraction-publishing-and-duplicate-task-links), the [test strategy](TEST_STRATEGY.md#extraction-publishing-and-duplicate-task-links-tasks-315-and-317), the [worker API](api/WORKER_API.md#publishing-items), OpenAPI (`duplicate` on approval, `duplicateOfTaskId` on items), the [extraction worker README](../services/extraction-worker/README.md#run-as-a-pipeline-stage) and ADRs 006, 020 and 033 are updated. Evidence is automated tests on synthetic data; no real meeting has run end to end. Team approval of ADR 035, its limits and the 0.8 threshold is not recorded.

## 0.13.0 · 2026-12-15 · Leader-orchestrated recording requirements (ADR 034)

[PR #80](https://github.com/Meeting-Trace-b013/TraceMate/pull/80) adds [ADR 034](decisions/034-leader-orchestrated-recording.md), Accepted. It records the maintainer's 2026-12-15 decisions D1 to D9: the leader starts the meeting, which requests recording, and each participant explicitly accepts or declines. Recording then starts automatically and stops when the meeting ends. The manual Start, Pause, Resume and Stop controls give way to a privacy stop with a durable local hold and to withdrawal. Strict becomes the default recording mode, a new Compatibility mode keeps the ADR 025 override, and registration requires a versioned recording and AI processing policy. Requirements baseline 0.13.0 records the [approved deviations from Features](requirements/SRS.md#approved-deviations-from-features) (pp. 2–4) and rewrites FR-003, FR-005 to FR-009, FR-019, FR-023, FR-024 and NFR-004. It adds FR-039 (leader consent roster) and FR-040 (automatic recording lifecycle). The [traceability matrix](requirements/TRACEABILITY.md#leader-orchestrated-recording-adr-034) marks the new behavior Planned and notes that earlier evidence covers retired behavior. ADRs 003, 012, 015, 016, 024, 025, 027, 028 and 029 gain a short note pointing to ADR 034, and the [decision register](decisions/README.md) lists it. `AGENTS.md`, the [system architecture](architecture/SYSTEM_ARCHITECTURE.md), the [demo story](DEMO_STORY.md) and [thesis chapter 3](thesis/03-requirements.md) follow. Documentation only: no code, contract or migration changes, and no requirement is marked Verified.

## 2026-12-15 · Results schema hardening (task number unassigned)

Migration 0011 implements the maintainer's R10 to R12. [ADR 033](decisions/033-results-persistence.md#schema-hardening-migration-0011) now records the database rules as approved, adds R10 to R12 and the [hardening section](decisions/033-results-persistence.md#schema-hardening-migration-0011), and records R13: a summary written after a withdrawal is withheld whole and regenerated from eligible sealed lines, planned for summary publishing. The [decision register](decisions/README.md), the [database design](architecture/DATABASE_DESIGN.md#results-migration), a [test strategy section](TEST_STRATEGY.md#results-schema-hardening-unassigned) and a [traceability section](requirements/TRACEABILITY.md#results-schema-hardening-unassigned) follow. Requirement wording and status, the OpenAPI contract, the worker API and the documentation version are unchanged.

## 2026-12-15 · Meeting results schema (task number unassigned)

[PR #79](https://github.com/Meeting-Trace-b013/TraceMate/pull/79) adds [ADR 033](decisions/033-results-persistence.md), which records the maintainer's decisions R1 to R9 for meeting results and the proposed database rules of migration 0010. The PR also adds a row to the [decision register](decisions/README.md), a pointer from [ADR 030](decisions/030-processing-jobs.md#planned-not-implemented), the new and extended tables in the [database design](architecture/DATABASE_DESIGN.md#results-migration), a [test strategy section](TEST_STRATEGY.md#meeting-results-schema-unassigned) and a [traceability section](requirements/TRACEABILITY.md#meeting-results-schema-unassigned). Requirement wording and status, the OpenAPI contract, the worker API and the documentation version are unchanged. Reconciling PR #78's records is a later pull request.

## 2026-12-15 · Meeting results screen (task number unassigned)

[PR #78](https://github.com/Meeting-Trace-b013/TraceMate/pull/78) records the desktop results screen for [FR-013](requirements/SRS.md#fr-013) and [FR-017](requirements/SRS.md#fr-017) in the [traceability matrix](requirements/TRACEABILITY.md#meeting-results-screen-unassigned) (a new section, and the FR-013 and FR-017 rows), the SRS delivery note, the [design system](design/DESIGN_SYSTEM.md), the [contract notes](api/CONTRACT_NOTES.md) and a new [test strategy section](TEST_STRATEGY.md#meeting-results-screen-unassigned). The proposed `MeetingSummary` in [OpenAPI](api/openapi.yaml) and the shared types gains per-topic and per-next-step evidence segment IDs. Both read routes stay proposed and unimplemented, which is the recorded integration blocker. FR-013 and FR-017 stay Planned. Requirement wording, the database and the documentation version are unchanged. Team approval of the contract change is not recorded.

## 0.12.1 · 2026-12-13 · Task 3.21 leader Finalize & process screen

[PR #75](https://github.com/Meeting-Trace-b013/TraceMate/pull/75) records the desktop side of [FR-011](requirements/SRS.md#fr-011) and the progress display of [FR-012](requirements/SRS.md#fr-012). The [traceability matrix](requirements/TRACEABILITY.md#task-321--leader-finalize--process-screen), the SRS delivery note, [ADR 030](decisions/030-processing-jobs.md#desktop-finalize-screen-task-321) (a new section, and the "no desktop screen" limit and plan item are removed), [ADR 029](decisions/029-leader-live-status.md), thesis chapter 5, the [design system](design/DESIGN_SYSTEM.md) and a new [test strategy section](TEST_STRATEGY.md#leader-finalize--process-screen-task-321) say what is implemented and how it is checked. Requirement wording, the API contract, OpenAPI and the database are unchanged. Status: implemented, not Verified. No real worker has run, Windows is Blocked for this platform-sensitive change, and hosted CI is Deferred.

## 2026-12-14 · Tasks 3.13 and 3.14 meeting timeline and cross-track guards

The speech worker gains `tm-speech timeline`, which merges every participant's transcribed track into one numbered timeline on server time. It maps track time back to media offsets through the chunk list, so pauses keep their length, and interpolates the sealed clock samples as [ADR 010](decisions/010-clock-alignment.md) describes. Every line keeps its session and participant. The cross-track guards mark a line as an echo only with overlapping times within the clock bounds, contained wording and a clearly lower level on its own microphone. Echoes and same-speaker repeats leave the extraction lines but stay in the timeline with flags, and genuine overlap is kept. [ADR 009](decisions/009-speaker-overlap.md#implementation-tasks-313-and-314) moves from Proposed to Implemented, not Verified, with the rules and thresholds. Updated ADR 010's last risk, the ADR 013 consequences, the decision register, the [traceability matrix](requirements/TRACEABILITY.md#tasks-313-and-314--meeting-timeline-and-cross-track-guards) rows for [FR-026](requirements/SRS.md#fr-026) and [FR-027](requirements/SRS.md#fr-027), the [test strategy](TEST_STRATEGY.md#meeting-timeline-and-cross-track-guards-tasks-313-and-314) and the speech worker README. Evidence is the worker test suite with synthetic segments. The thresholds come from the prototype and are not measured, and the timeline does not yet run inside a processing job (Task 3.11). Requirement wording and the documentation version are unchanged. Team approval is not recorded.

## 2026-12-13 · Task 3.1 Cohere speech engine

Added [ADR 032](decisions/032-cohere-speech-engine.md), Proposed, which puts Cohere `cohere-transcribe-arabic-07-2026` first in the speech chain with Groq and local Whisper as fallbacks, based on the one-recording results in ADR 031, and rejects the Cohere and ElevenLabs hybrid. The speech worker gains the `cohere:<model>` engine and a stage rule that sends an engine without timestamps chunks of neighbouring speech regions of at most 30 s, skipping tiny or quiet chunks, plus a noise-output filter for that engine. A first run with one request per region scored 38.7% WER on the Task 2.18 recording, against 29.7% for the whole file. Updated the ADR 013 consequences, the decision register, the [traceability matrix](requirements/TRACEABILITY.md#task-219--speech-stage) and the speech worker README. [FR-027](requirements/SRS.md#fr-027) wording, the default chain and the requirements version are unchanged until team approval. Evidence is the worker test suite with fake HTTP clients. Per-region accuracy and real quotas are not measured. Team approval is not recorded.

## 2026-12-13 · Consolidated agent instructions

`AGENTS.md` is now the single short instruction file for Codex and Claude Code, and `CLAUDE.md` imports it again, so both agents read the same rules. The previous `CLAUDE.md` told agents to run the full suite before every PR, which contradicted IMPLEMENT, and did not mention the execution modes. Architecture, UX direction and verification detail that other documents already own became pointers. The [Git workflow](development/GIT_WORKFLOW.md#agent-workflow) gains the Understand → Plan → Implement → Self-review → Verify → Deliver sequence with planning proportional to the task, [sessions and handoffs](development/GIT_WORKFLOW.md#sessions-and-handoffs) (one task per session, compact handoffs, a fresh session per task) and progressive testing in [Running checks](development/GIT_WORKFLOW.md#running-checks), where the repeated evidence reuse rule now lives once. Execution modes, security and architectural rules, acceptance, coverage and cross-platform requirements, the merge authorization and the $0 Actions limit are unchanged. Hosted CI is deferred ([record](TEST_STRATEGY.md#deferred-verification-for-the-agent-workflow-updates)).

## 2026-12-13 · Agent execution modes for efficiency

[PR #71](https://github.com/Meeting-Trace-b013/TraceMate/pull/71) reorders the [execution modes](development/GIT_WORKFLOW.md#execution-modes) to IMPLEMENT, REVIEW, FINALIZE and VERIFY, each with a stop point, and adds COMPLETE, the default for task requests, which runs all four in one request and stops on an unresolved failure or blocker. IMPLEMENT runs only targeted tests and scoped checks. FINALIZE completes documentation, records the permitted deferrals, syncs with `dev` once and plans the verification commands. VERIFY runs that plan once on the final candidate without committing. [Running checks](development/GIT_WORKFLOW.md#running-checks) keeps the acceptance runner from duplicating individual checks, skips checks the environment cannot run and allows one isolated retry for a transient failure. A [documentation-only evidence reuse rule](development/GIT_WORKFLOW.md#proposed-documentation-only-evidence-reuse) is proposed and not in effect until a maintainer approves it. Security, acceptance, coverage and cross-platform requirements, the merge authorization and the $0 Actions limit are unchanged. Hosted CI is deferred ([record](TEST_STRATEGY.md#deferred-verification-for-the-agent-workflow-updates)).

## 0.12.0 · 2026-12-13 · Task 3.7 clock sync

Recorded clock alignment for [FR-026](requirements/SRS.md#fr-026). [ADR 010](decisions/010-clock-alignment.md) moves from Proposed to Implemented with the algorithm, the chosen numbers and why, the database clock source, the protection reasoning and the limits. Asymmetric latency is bounded, not corrected. Documented `GET /api/v1/time` as implemented in [OpenAPI](api/openapi.yaml) and the [contract notes](api/CONTRACT_NOTES.md#server-time), and filled the worker API example's clock samples. Updated the hand-offs and the clock-skew risk in [ADR 022](decisions/022-recorder-core.md), [ADR 024](decisions/024-recording-lifecycle.md) and [ADR 027](decisions/027-upload-queue.md), including proposal 6. [ADR 018](decisions/018-audio-chunk-intake.md) notes the shared clock, and its checks are unchanged. Added desktop journal schema v7 to [database design](architecture/DATABASE_DESIGN.md), the sampler to [system architecture](architecture/SYSTEM_ARCHITECTURE.md), a [Clock sync (Task 3.7)](TEST_STRATEGY.md#clock-sync-task-37) section with automated coverage and the Windows manual steps (not run), and Task 3.7 to [traceability](requirements/TRACEABILITY.md), the [SRS](requirements/SRS.md) status and thesis chapters [5](thesis/05-implementation.md) and [6](thesis/06-evaluation.md). FR-026 is Implemented, not Verified. Team approval is not recorded.

## 0.11.2 · 2026-12-13 · Task 3.5 Review API

[PR #69](https://github.com/Meeting-Trace-b013/TraceMate/pull/69) records delivery and fixture evidence for the review portions of FR-014, FR-015 and FR-016 in the SRS delivery note, traceability, database design, API and architecture notes, decision records, test strategy and thesis chapters 4–6. Requirement wording and wire schema scope are unchanged. The [verification record](https://github.com/Meeting-Trace-b013/TraceMate/pull/69#issuecomment-7677305522) distinguishes the combined runner's backup fixture-count failure from the successful isolated retry. Task 3.15 production integration and approval of field mapping, warning policy and rerun reconciliation remain pending.

## 0.11.1 · 2026-12-13 · Task 2.18 speech language approach

Added [ADR 031](decisions/031-speech-language-approach.md), Proposed, which recommends `--language auto` with a vocabulary list for mixed Arabic and English meetings and never Arabic-only. Evidence is one room-microphone recording of a read, fictional script (lines 1 to 87, about 12 minutes, 1,294 reference words) scored with `tm-norm-1` against the script text, which was not checked by listening. Groq `whisper-large-v3` gave 76.3% WER in Arabic mode, 44.3% in auto, 45.3% in mixed and 40.0% in auto with hints. Cohere and ElevenLabs runs on the whole file, outside the stage, are recorded as input for Task 3.1. The recording, reference and transcripts stay outside Git. Updated the [traceability matrix](requirements/TRACEABILITY.md#task-216--speech-evaluation-toolkit), thesis chapter 6, the [two-laptop acceptance](development/TWO_LAPTOP_ACCEPTANCE.md) row for 2.18, the ADR 013 consequences, the decision register and the speech worker README. [FR-018](requirements/SRS.md#fr-018) wording, its Arabic default and its Implemented status are unchanged, because one recording is not verification. Removed the stale 0.5.1 version line that a merge left beside the current version in the SRS, the matrix and the thesis README. Team approval is not recorded.

## 2026-12-13 · FE-07 live recording

Recorded the participant recorder console, the Microphone and Smart Mute sections and the leader's live status table in the [FE-07 record](design/FE-07-LIVE-RECORDING.md), with before and after captures under `design/baseline/fe-07/`. Added the FE-07 test-strategy section. The microphone, Strict override, Google Meet and live status manual procedures now quote the new mute wording, the 1.5 s silence rule, **Last known** and the count strip. Added an FE-07 presentation note to [ADR 029](decisions/029-leader-live-status.md#fe-07-presentation). Updated the SRS delivery note, the traceability narrative, the design system, the audits, the shell record, the README's presence sentence and the thesis implementation chapter. The change is platform-sensitive. Windows verification is blocked until a Windows desktop is available, and hosted CI is deferred.

## 2026-12-13 · Task 3.22 accepting the notice again

Accepting the same notice version while the grant is current now returns that grant and adds no consent record, so earlier sealed recordings stay complete for [FR-011](requirements/SRS.md#fr-011). The request and response shapes and requirement wording are unchanged. A newer notice version, a decline followed by an agreement and a stored offline decline behave as before and are listed as open. Updated [ADR 030](decisions/030-processing-jobs.md#accepting-the-notice-again-task-322), [ADR 015](decisions/015-meetings-and-consent.md), the OpenAPI description, the contract notes, the [test strategy](TEST_STRATEGY.md#accepting-the-notice-again-task-322) and the [traceability matrix](requirements/TRACEABILITY.md).

## 2026-12-13 · FE-06 meetings and consent

Recorded meeting scheduling, start and end for owners and leaders, the meeting room for every state, and the separate join, recording consent and local recording steps in the [FE-06 record](design/FE-06-MEETINGS-CONSENT.md), with before and after captures under `design/baseline/fe-06/`. Added the FE-06 test-strategy section. The sign-in, microphone and recorder manual procedures now use **Join meeting** and **Agree to recording**. Updated the SRS delivery note, the traceability narrative, the design system, the audit and shell cross-references, the API client notes, the README and the thesis implementation chapter. The change is platform-sensitive. Windows verification is blocked until a Windows desktop is available, and hosted CI is deferred.

## 2026-12-13 · FE-05 projects and members

Redesigned the desktop project list and meeting workspace, added the project roster and owner controls, and exposed speech language, summary language and vocabulary through five typed desktop methods. Updated the design record, test strategy, requirements evidence, API client notes and thesis implementation. Windows verification and hosted CI are outstanding. [FE-05 record](design/FE-05-PROJECTS-MEMBERS.md)

## 0.5.1 · 2026-12-10 · Task 3.16 meeting summary

Added the meeting summary step to the extraction worker for [FR-028](requirements/SRS.md#fr-028): overview, topics and next steps in Arabic or English, `auto` language by Arabic and English letter count with Arabic winning ties, approximately 12,000-character parts with one model call per part, and removal of any topic or next step without a valid evidence line. The prompt is versioned `tm-summary-1`. Set FR-028 to Implemented in the [traceability matrix](requirements/TRACEABILITY.md#task-316--meeting-summary), updated the [extraction worker README](../services/extraction-worker/README.md#summarize-a-meeting) and the ADR 020 consequences. Requirement wording is unchanged. Evidence is the local worker test suite with scripted replies. Wiring the FR-018 summary-language setting, the app view, a CLI command and real model output remain pending.

## 2026-12-13 · FE-04 desktop authentication

Recorded the redesigned sign-in, registration and session restore screens in the [authentication record](design/FE-04-AUTHENTICATION.md), with automated results, a macOS Electron comparison against the previous build and captures under `design/baseline/fe-04/`. The change is renderer visual under the [temporary local verification policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable), so Windows is listed as deferred, and screen-reader passes remain open. Updated the [design system](design/DESIGN_SYSTEM.md), the [redesign plan](design/AUDIT.md#redesign-order), the [FE-01 plan](design/FE-01-AUDIT.md#6-prioritized-implementation-plan), the [test strategy](TEST_STRATEGY.md#fe-04-authentication) and its manual sign-in check, [traceability](requirements/TRACEABILITY.md#fe-04--desktop-authentication), the thesis implementation chapter, the development notes and the README troubleshooting table, which now name the **Server unavailable** footer and **Check again**. Requirement scope, the SRS, the API and IPC contracts and the documentation version are unchanged.

## 2026-12-13 · Temporary local verification while hosted CI is unavailable

The organization's free GitHub Actions minutes are used up. The [Git workflow](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable) now has a temporary policy that replaces the **TraceMate CI** requirement until the quota resets. The baseline checks are always required on a clean checkout of the latest PR commit, and the commit must contain the current `dev`. Database, deployment and worker checks follow the CI classifier. Desktop changes are sorted into tiers: platform-sensitive changes (main process, IPC, recording, Smart Mute, native code, packaging, or any change to when capture stops) need Windows and macOS. Renderer-only changes need Electron checks, plus visual verification for visible ones, on one platform, and the other platform is deferred. Results are recorded as passed, failed, skipped, deferred or blocked. Deferred items are copied into the task record, and a missing Actions check never counts as passed. Approval keeps its normal rules: optional for `dev`, required for `main`. A maintainer authorizes every merge in a PR comment. The policy takes effect when it merges, it does not reopen the pull requests merged since 8 December, it keeps the workflows and the $0 Actions limit, and it explains how to return to hosted CI. CONTRIBUTING, AGENTS, the PR template and the [test strategy](TEST_STRATEGY.md#continuous-verification) point to it. The [FE-03 shell record](design/FE-03-SHELL.md#merged-revision-9cfb5ca), its traceability entry and the test strategy now record the macOS evidence for the merged revision `9cfb5ca` and list the outstanding Windows verification, which has not run. Requirement scope, the SRS and the thesis are unchanged, and so is the documentation version.

## 2026-12-13 · FE-03 desktop application shell

Recorded the signed-in application shell, its navigation and focus rules, the reachability status and the recording guard in the [shell record](design/FE-03-SHELL.md), with automated results and macOS Electron verification. A later run on macOS found and fixed truncated Arabic-first breadcrumbs, which showed only their Latin tail. It corrected the record's outage step to match ADR 024, which stops capture when the authorization lease expires, and the over-long fixture name. It added captures under `design/baseline/fe-03/` and a truncation rule to the design system's typography guidance. Windows and screen-reader passes remain pending. Updated the [design system](design/DESIGN_SYSTEM.md), [test strategy](TEST_STRATEGY.md#fe-03-application-shell), [system architecture](architecture/SYSTEM_ARCHITECTURE.md), [traceability](requirements/TRACEABILITY.md#fe-03--desktop-application-shell), the thesis implementation chapter and a proposed navigation note in [ADR 024](decisions/024-recording-lifecycle.md). Requirement scope, the API and IPC contracts and the documentation version are unchanged.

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
