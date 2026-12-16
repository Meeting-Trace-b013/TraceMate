# Legal text for TraceMate (drafts)

These are the three texts a person accepts at registration and at their next sign-in ([ADR 037](../decisions/037-account-recording-consent.md)). The maintainer **approved the wording on 2026-12-16** (their reply "approve" to the drafts in the planning review, recorded in [PR #96](https://github.com/Meeting-Trace-b013/TraceMate/pull/96)). The text still holds **placeholders**. Nothing here is shown to a user, shipped in the app or seeded into the database until they are filled with real values. Filling them changes no wording, but it is made in a commit that the maintainer reviews, and a change to any sentence needs approval again.

**This is not legal advice.** The drafts describe what TraceMate does today, as the repository records it. Before real participants use TraceMate, someone with authority over the project (and, if the university requires it, its ethics or data-protection office) should read them.

| Document                                         | Draft                                        | Becomes                                      | Status                                             |
| ------------------------------------------------ | -------------------------------------------- | -------------------------------------------- | -------------------------------------------------- |
| Terms of Service                                 | [terms-of-service.md](terms-of-service.md)   | `policy_documents` kind `terms`, version 1   | **Wording approved 2026-12-16, placeholders open** |
| Privacy Policy                                   | [privacy-policy.md](privacy-policy.md)       | `policy_documents` kind `privacy`, version 1 | **Wording approved 2026-12-16, placeholders open** |
| Recording consent (the notice shown in Settings) | [recording-consent.md](recording-consent.md) | `consent_notices` version `recording-v2`     | **Wording approved 2026-12-16, placeholders open** |

## How approval is recorded

1. The maintainer reads the three drafts and either approves them or names changes.
2. Changes are made in these files and the version line at the top of each file changes.
3. When the maintainer approves, the status above changes to **Approved on YYYY-MM-DD by NAME**, with the PR or message that confirms it. Editing a draft never approves it ([documentation rules](../DOCUMENTATION.md#maintaining-affected-documents)).
4. FEAT-01 copies the approved text into the database seed. After that the text of a version never changes. A change is a new version, which every account is asked to accept again.

## What the maintainer must fill in

Each placeholder is written `[LIKE THIS]` in the drafts.

| Placeholder           | Where it is used               | Why the repository cannot answer it                                                                                                                                       |
| --------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[OPERATOR NAME]`     | Terms, Privacy Policy          | The leader hosts the server ([ADR 019](../decisions/019-leader-hosted-deployment.md)). Who answers for the data is a decision, not code.                                  |
| `[CONTACT EMAIL]`     | Terms, Privacy Policy, consent | Where a person asks for access, correction or deletion.                                                                                                                   |
| `[GOVERNING LAW]`     | Terms                          | Depends on the university and the country.                                                                                                                                |
| `[MINIMUM AGE]`       | Terms, Privacy Policy          | Depends on the university and the country.                                                                                                                                |
| `[RETENTION FIGURES]` | Privacy Policy                 | The drafts use the [ADR 007](../decisions/007-retention-deletion.md) defaults, which the maintainer confirmed on 2026-12-16. The word-for-word text still needs approval. |

## Facts the drafts rely on

Each statement in the drafts comes from a record in this repository, so a reviewer can check it.

- Only the signed-in person's own microphone is captured, as a 16 kHz mono FLAC track, while a meeting is being recorded ([ADR 001](../decisions/001-participant-recording.md)).
- The server is run by a team member on their own computer and reached through a Cloudflare tunnel ([ADR 019](../decisions/019-leader-hosted-deployment.md)).
- Speech is transcribed by Cohere first, then Groq Whisper, then a local Faster-Whisper model ([ADR 032](../decisions/032-cohere-speech-engine.md)). Text is analysed by a chain of language models from Groq and Google Gemini, with an optional local model ([ADR 020](../decisions/020-extraction-stage.md)). The exact providers depend on how the server is configured.
- AI output is a suggestion until an owner, leader or reviewer approves it.
- Retention defaults are in [ADR 007](../decisions/007-retention-deletion.md). They are accepted for the functional baseline, but the deletion tooling is not built.
- A person who withdraws recording consent stops future capture. Audio recorded before is kept and processed ([ADR 037 C4](../decisions/037-account-recording-consent.md#decisions)).
