# Legal text for TraceMate

These are the three texts a person accepts at registration and at their next sign-in ([ADR 037](../decisions/037-account-recording-consent.md)). The current versions are `terms-v4`, `privacy-v4` and `recording-v5`. `privacy-v4` (DOC-20) says plainly in section 5 that automatic deletion is not running yet. `terms-v4` and `recording-v5` (DOC-22) name the Settings page **Privacy & recording**, as the app does; `terms-v3` and `recording-v4` called it **Privacy & Recording**, and nothing else changed. The maintainer **approved them on 2026-12-23** in the DOC-03 planning review, after filling in the placeholders the DOC-02 drafts had left open. Migration 0024 seeds `terms-v3`, `privacy-v3` and `recording-v4`, migration 0025 seeds `privacy-v4`, and migration 0026 seeds `terms-v4` and `recording-v5`. They have the same wording as `terms-v2`, `privacy-v2` and `recording-v3` (DOC-02, migration 0023), which brought the texts in line with the three project roles ([ADR 039](../decisions/039-project-leadership.md)), the Meeting Host ([ADR 040](../decisions/040-meeting-host-authorization.md)) and Smart Mute's one mode ([ADR 042](../decisions/042-default-mute-only.md)) and went live with the placeholders visible. The only differences are the filled values below and two review notes the maintainer removed. Every earlier version stays in the database word for word, so each acceptance still names the words that were shown. `terms-v1`, `privacy-v1` and `recording-v2` were approved on 2026-12-16 (the maintainer's reply "approve" in the planning review, recorded in [PR #96](https://github.com/Meeting-Trace-b013/TraceMate/pull/96)). Because the stored text of a version never changes, any later change, even to one word, is a new version with a new migration, and every account is asked to accept again.

**This is not legal advice.** The texts describe what TraceMate does today, as the repository records it. Before real participants use TraceMate, someone with authority over the project (and, if the university requires it, its ethics or data-protection office) should read them.

| Document                                         | File                                         | Stored as                                       | Status                                                |
| ------------------------------------------------ | -------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------- |
| Terms of Service                                 | [terms-of-service.md](terms-of-service.md)   | `policy_documents` kind `terms`, `terms-v4`     | **Approved on 2026-12-23 by the maintainer** (DOC-22) |
| Privacy Policy                                   | [privacy-policy.md](privacy-policy.md)       | `policy_documents` kind `privacy`, `privacy-v4` | **Approved on 2026-12-23 by the maintainer** (DOC-20) |
| Recording consent (the notice shown in Settings) | [recording-consent.md](recording-consent.md) | `consent_notices` version `recording-v5`        | **Approved on 2026-12-23 by the maintainer** (DOC-22) |

## How approval is recorded

1. The maintainer reads the texts and either approves them or names changes.
2. Changes are made in these files and the version line at the top of each file changes.
3. When the maintainer approves, the status above changes to **Approved on YYYY-MM-DD by the maintainer**, with the PR or message that confirms it. Editing a text never approves it ([documentation rules](../DOCUMENTATION.md#maintaining-affected-documents)).
4. A new migration copies the approved text into the database, and `currentPolicyVersions` in `apps/api/src/modules/auth/policies.ts` names it. After that the text of a version never changes. `apps/api/tests/legal-text.ts` fails if the stored text and these files differ.

## Filled values (maintainer, 2026-12-23)

| Placeholder in the DOC-02 drafts | Value                                  | Where it is used               |
| -------------------------------- | -------------------------------------- | ------------------------------ |
| `[OPERATOR NAME]`                | The TraceMate graduation project team  | Terms, Privacy Policy          |
| `[CONTACT EMAIL]`                | tracemate2@gmail.com                   | Terms, Privacy Policy, consent |
| `[GOVERNING LAW]`                | the laws of the Arab Republic of Egypt | Terms                          |
| `[MINIMUM AGE]`                  | 18                                     | Terms, Privacy Policy          |
| `[DATE OF APPROVAL]`             | 23 December 2026                       | Terms, Privacy Policy          |

The maintainer also removed two review notes: the call for a lawyer or the university to review Terms section 9, which is kept as written, and the Privacy Policy's note that deletion tooling is not built, which now promises only that a request is answered with what can and cannot be removed. Retention uses the [ADR 007](../decisions/007-retention-deletion.md) defaults, which the maintainer confirmed on 2026-12-16.

## Facts the texts rely on

Each statement in the texts comes from a record in this repository, so a reviewer can check it.

- Only the signed-in person's own microphone is captured, as a 16 kHz mono FLAC track, while a meeting is being recorded ([ADR 001](../decisions/001-participant-recording.md)).
- The server is run by a team member on their own computer and reached through a Cloudflare tunnel ([ADR 019](../decisions/019-leader-hosted-deployment.md)).
- Speech is transcribed by Cohere first, then Groq Whisper, then a local Faster-Whisper model ([ADR 032](../decisions/032-cohere-speech-engine.md)). Text is analysed by a chain of language models from Groq and Google Gemini, with an optional local model ([ADR 020](../decisions/020-extraction-stage.md)). The exact providers depend on how the server is configured.
- A project has three roles, Leader, Co-Leader and Member, and a Member can be given permission to review ([ADR 039](../decisions/039-project-leadership.md)). AI output is a suggestion until a Leader, a Co-Leader or a Member with that permission approves it.
- The meeting's Host starts the group recording, and every joined, consenting participant's app then records without a press ([ADR 040](../decisions/040-meeting-host-authorization.md), [FR-040](../requirements/SRS.md#fr-040)). The Host and the project's Leader and Co-Leaders see the meeting panel with each person's consent and recorder status.
- Smart Mute pauses on a detected mute. When it cannot tell, recording continues and the app says so ([ADR 042](../decisions/042-default-mute-only.md)).
- Retention defaults are in [ADR 007](../decisions/007-retention-deletion.md). They are accepted for the functional baseline, but the deletion tooling is not built ([FR-034](../requirements/SRS.md#fr-034) and [FR-035](../requirements/SRS.md#fr-035) are Planned). `privacy-v4` says so and promises a new version before automatic deletion starts. Evidence clips are not built either, so `privacy-v4` no longer names them.
- A person who withdraws recording consent stops future capture. Audio recorded before is kept and processed ([ADR 037 C4](../decisions/037-account-recording-consent.md#decisions)). Withdrawing is not final: agreeing again continues the same meeting recording. A separate notification of a consent change to the Host, Leader and Co-Leaders is Postponed ([FR-042](../requirements/SRS.md#fr-042)), so the texts promise only what the meeting panel shows.
