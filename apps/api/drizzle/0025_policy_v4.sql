-- DOC-20: the maintainer approved privacy-v4 on 2026-12-23. Section 5 now says
-- plainly that automatic deletion is not running yet, the timers apply only
-- once it starts, and evidence clips are no longer named; section 6 names the
-- Settings page as the app does. Terms and the recording notice are unchanged.
-- Earlier versions stay. Seed text: docs/legal, word for word;
-- apps/api/tests/legal-text.ts fails if the stored text and the file differ.
INSERT INTO "policy_documents" ("kind", "version", "text") VALUES ('privacy', 'privacy-v4', $policy$## 1. Who runs TraceMate

The TraceMate graduation project team ("we") runs this TraceMate server. It runs on a computer belonging to a member of the project team, and your app reaches it over an encrypted connection through a relay service (Cloudflare Tunnel). Contact: tracemate2@gmail.com. You must be at least 18 years old to use TraceMate.

## 2. What we collect

| What                                                                                                                            | When                                                                        | Why                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Your email address, display name and a hashed password                                                                          | You register                                                                | To identify you and let you sign in. We never store your password itself.                                                                              |
| Which projects you belong to and your role in each                                                                              | You are added to a project                                                  | To decide what you can see and do.                                                                                                                     |
| Which meetings you joined and when                                                                                              | You join a meeting                                                          | To show the team who attended and to link what you said to you.                                                                                        |
| **Audio of your own microphone** (16 kHz mono FLAC)                                                                             | Only while **your recording consent is on** and a meeting is being recorded | To produce the transcript, summary and suggestions.                                                                                                    |
| Whether your recorder is running, paused (and why, for example muted) or has no signal, and how much has uploaded               | While you are in a meeting being recorded                                   | So the meeting's Host and the project's Leader and Co-Leaders can see the meeting is being captured. It contains no audio.                             |
| Whether your microphone is muted, as seen by your operating system, your meeting application or the TraceMate browser extension | While recording                                                             | To pause recording while you are muted ("Smart Mute"). If TraceMate cannot tell, it keeps recording and tells you. We keep the state, not the content. |
| Your recording consent decisions, with the version and the time                                                                 | You accept or withdraw                                                      | To prove what you agreed to and when.                                                                                                                  |
| Transcripts, summaries and the tasks and decisions suggested from them                                                          | After a meeting is processed                                                | To give your team the results.                                                                                                                         |
| Technical logs without audio, transcripts or passwords                                                                          | Always                                                                      | To keep the service working and secure.                                                                                                                |

We do **not** collect other people's microphones, video, screens or the content of your other applications.

## 3. Who can see it

- **Your project's members** can read the transcripts, summaries and approved items of the project's meetings. A transcript names who said each line.
- **The meeting's Host and the project's Leader and Co-Leaders** can also see, for a meeting, who has agreed to recording, each person's recorder status and whose audio is missing from a transcript and why.
- **Nobody outside the project** can read the project's data. Members of other projects cannot.
- **Our server administrator** (the person who runs the computer) can technically reach the stored data and backups. The TraceMate graduation project team limits this to what is needed to run and repair the service.

## 4. Services that process your data

To turn audio into text and text into suggestions, TraceMate sends data to these kinds of provider. Which ones are used depends on how the server is set up.

| What is sent                            | To what                                                                                                       | For                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Your audio** in short pieces          | A speech-recognition service: Cohere, then Groq (Whisper), or a speech model that runs on the server computer | The transcript                                    |
| **Transcript text**                     | Language-model services: Groq, Google (Gemini), or a model that runs on the server computer                   | The summary and the suggested tasks and decisions |
| Traffic between your app and the server | Cloudflare (Tunnel)                                                                                           | Delivering it. It carries encrypted data.         |

These providers handle your data under their own terms. We do not send your audio or transcripts anywhere else, and we do not use them to train a model of our own.

## 5. How long we keep it

**Automatic deletion is not running yet.** This server does not yet remove audio by itself. Until it does, your recorded audio stays on your computer and on the server until it is deleted at your request (see section 6), and the timers below do not apply.

When automatic deletion starts, these defaults, confirmed by the maintainer on 2026-12-16, will apply:

- **On your computer**, the recorded audio is removed 3 days after the server confirms it has it.
- **On the server**, audio is converted to a speech-only compressed copy after 7 days, and the full audio is removed after 30 days. A pending review can delay removal.

Transcripts, summaries and approved tasks are kept for as long as the project exists. Account details stay while the account exists. The project team can change the timers for its project. We will publish a new version of this policy, and ask you to accept it, before automatic deletion starts.

## 6. Your choices

- **Recording consent.** You agree to it when you create your account, because recording is what TraceMate is for. You can turn it **off at any time** in **Settings → Privacy & recording**, and on again later. Off means TraceMate stops recording you from that moment, also in a meeting that is running.
- **What withdrawing does not do.** Audio recorded **before** you withdrew is kept and used to make that meeting's transcript and summary. It is **not** deleted when you withdraw. Withdrawing also does not remove what your team already approved.
- **Asking us to delete or correct.** Write to tracemate2@gmail.com to ask for access to your data, for it to be corrected, or for it to be deleted, including audio you recorded earlier. We will answer, and tell you what we can and cannot remove (for example, an approved task that other people rely on).
- **The privacy stop.** In a meeting you can stop your own recording at once without changing your consent. It stays stopped until you allow it again.
- **Tell the others.** If you use TraceMate in a meeting with people outside your team, they are not TraceMate users and their voices are not recorded by TraceMate, but you should still tell them you are using it.

## 7. How we protect it

Passwords are stored hashed. Connections use HTTPS. Audio sits in a private storage area on the server that other programs cannot read, and every request is checked against your project and role. Backups are encrypted. No system is perfectly secure, and a student project has limits. We cannot promise that nothing will go wrong.

## 8. Changes

A change to this policy is a **new version**. You will be asked to accept it the next time you sign in. A recording already running under the earlier version is not stopped by it.

## 9. Contact

tracemate2@gmail.com$policy$);
