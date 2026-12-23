-- DOC-02: new versions of the three legal texts (ADR 037). They name the three
-- project roles (ADR 039), the Meeting Host (ADR 040) and Smart Mute's one mode
-- (ADR 042). The earlier versions stay, so every acceptance still names the words
-- that were shown. Seed text: docs/legal, word for word; apps/api/tests/legal-text.ts
-- reads the same files and a test fails if the stored text and the files differ.
INSERT INTO "policy_documents" ("kind", "version", "text") VALUES ('terms', 'terms-v2', $policy$## 1. What TraceMate is

TraceMate helps a project team record what its members say in a meeting, turn it into a transcript and a summary, and suggest tasks and decisions for the team to review. It is a university graduation project, run by [OPERATOR NAME] ("we"). It is provided for study and project work, **as is**, and it may change, stop working or be shut down.

By creating an account you agree to these terms. If you do not agree, do not create an account.

## 2. Your account

- You must be at least [MINIMUM AGE] years old.
- Give a real email address and keep your password to yourself. You are responsible for what happens under your account.
- Tell us at [CONTACT EMAIL] if you think someone else is using it.

## 3. Projects and roles

Your account belongs to one or more projects. In each project you have one role: **Leader**, **Co-Leader** or **Member**. The role decides what you can do and see. A Member can also be given permission to review the AI's suggestions. Each meeting also has a **Host**, who starts and ends it and starts its group recording. The Host and the project's Leader and Co-Leaders can see who in a meeting has agreed to recording, whether each person's recorder is running, and whose audio is missing from a transcript. Other Members cannot. The Privacy Policy explains this in more detail.

## 4. Recording

- TraceMate records **only your own microphone**, only on your own computer, and only when **your recording consent is on** and the meeting's Host has started its group recording.
- You give or withdraw recording consent separately from these terms, in **Settings → Privacy & Recording**. You agree to recording consent when you create your account because recording is what TraceMate is for. If you withdraw it, you keep your account, and you can still attend meetings, read results and work on tasks without being recorded.
- Withdrawing consent stops recording from that moment. The Recording Consent text explains what happens to audio recorded before that moment.
- You use TraceMate alongside a meeting application such as Zoom, Teams, Meet or Discord. TraceMate is not a bot in that meeting and does not record other people's microphones. **You** are responsible for telling the other people in your meeting that the team uses TraceMate and for following the rules of your school, your employer and the places where the meeting's participants are.

## 5. AI output is a suggestion

TraceMate uses automatic speech recognition and language models. They make mistakes: they can mishear a word, miss a speaker, attach a task to the wrong person or invent something. Nothing the AI produces is official until your project's Leader, a Co-Leader or a Member given permission to review approves it. Do not rely on a transcript, summary or suggestion for anything important without checking it against what was said.

## 6. What you must not do

- Use TraceMate to record someone who has not agreed to it, or to record anything unlawfully.
- Try to read another project's data, to get around a role or to damage the service.
- Upload or share anything that is illegal or that you have no right to share.
- Use another person's account.

We may suspend an account that does this.

## 7. Your content

You and your team own what you record and what the team writes. You allow us to store and process it only to run TraceMate for your project, as the Privacy Policy describes.

## 8. Changes and ending

- We may change these terms. A change is a **new version**. You are asked to accept it the next time you sign in, and you cannot keep using TraceMate for new work until you do.
- You can stop using TraceMate at any time. Closing an account and removing its data is requested at [CONTACT EMAIL] and is handled as the Privacy Policy describes.

## 9. No guarantee and limits on our responsibility

TraceMate is a student project. We do not promise that it will be available, accurate or free of errors, or that audio and text will never be lost. To the extent the law allows, we are not responsible for loss that comes from using it. [A LAWYER OR THE UNIVERSITY SHOULD REVIEW THIS SECTION BEFORE APPROVAL.]

## 10. Law and contact

These terms are governed by [GOVERNING LAW]. Questions: [CONTACT EMAIL].$policy$);
--> statement-breakpoint
INSERT INTO "policy_documents" ("kind", "version", "text") VALUES ('privacy', 'privacy-v2', $policy$## 1. Who runs TraceMate

[OPERATOR NAME] ("we") runs this TraceMate server. It runs on a computer belonging to a member of the project team, and your app reaches it over an encrypted connection through a relay service (Cloudflare Tunnel). Contact: [CONTACT EMAIL]. You must be at least [MINIMUM AGE] years old to use TraceMate.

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
- **Our server administrator** (the person who runs the computer) can technically reach the stored data and backups. [OPERATOR NAME] limits this to what is needed to run and repair the service.

## 4. Services that process your data

To turn audio into text and text into suggestions, TraceMate sends data to these kinds of provider. Which ones are used depends on how the server is set up.

| What is sent                            | To what                                                                                                       | For                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Your audio** in short pieces          | A speech-recognition service: Cohere, then Groq (Whisper), or a speech model that runs on the server computer | The transcript                                    |
| **Transcript text**                     | Language-model services: Groq, Google (Gemini), or a model that runs on the server computer                   | The summary and the suggested tasks and decisions |
| Traffic between your app and the server | Cloudflare (Tunnel)                                                                                           | Delivering it. It carries encrypted data.         |

These providers handle your data under their own terms. We do not send your audio or transcripts anywhere else, and we do not use them to train a model of our own.

## 5. How long we keep it

The planned defaults, confirmed by the maintainer on 2026-12-16, are:

- **On your computer**, the recorded audio is removed 3 days after the server confirms it has it.
- **On the server**, audio is converted to a speech-only compressed copy after 7 days, and the full audio is removed after 30 days. Transcripts, summaries, approved tasks and the short evidence clips that back them are kept for as long as the project exists. A pending review can delay removal.
- Account details stay while the account exists.

These timers are defaults the project team can change for its project. If the removal tools are not yet running on this server, audio stays until they are. [OPERATOR NAME] will say so when it applies.

## 6. Your choices

- **Recording consent.** You agree to it when you create your account, because recording is what TraceMate is for. You can turn it **off at any time** in **Settings → Privacy & Recording**, and on again later. Off means TraceMate stops recording you from that moment, also in a meeting that is running.
- **What withdrawing does not do.** Audio recorded **before** you withdrew is kept and used to make that meeting's transcript and summary. It is **not** deleted when you withdraw. Withdrawing also does not remove what your team already approved.
- **Asking us to delete or correct.** Write to [CONTACT EMAIL] to ask for access to your data, for it to be corrected, or for it to be deleted, including audio you recorded earlier. We will answer, and tell you what we can and cannot remove (for example, an approved task that other people rely on). [DELETION TOOLING IS NOT YET BUILT: CONFIRM THE PROCESS.]
- **The privacy stop.** In a meeting you can stop your own recording at once without changing your consent. It stays stopped until you allow it again.
- **Tell the others.** If you use TraceMate in a meeting with people outside your team, they are not TraceMate users and their voices are not recorded by TraceMate, but you should still tell them you are using it.

## 7. How we protect it

Passwords are stored hashed. Connections use HTTPS. Audio sits in a private storage area on the server that other programs cannot read, and every request is checked against your project and role. Backups are encrypted. No system is perfectly secure, and a student project has limits. We cannot promise that nothing will go wrong.

## 8. Changes

A change to this policy is a **new version**. You will be asked to accept it the next time you sign in. A recording already running under the earlier version is not stopped by it.

## 9. Contact

[CONTACT EMAIL]$policy$);
--> statement-breakpoint
INSERT INTO "consent_notices" ("version", "text") VALUES ('recording-v3', $policy$**Recording and AI processing**

Recording is what TraceMate is for, so you need to agree to the following to create an account. You can change your mind at any time in **Settings → Privacy & Recording**. If you withdraw, you keep your account and can still attend meetings, read results and work on tasks, and you are not recorded.

If you agree:

1. When the meeting's Host starts the group recording in a meeting you have joined, TraceMate records **only your own microphone**, on your own computer, as a separate audio track. You do not need to press anything. It does not record anyone else. It pauses while it can see that you are muted. **If it cannot tell whether you are muted**, for example because your meeting application cannot be read, it keeps recording and tells you so on screen.
2. The track is uploaded to your project's TraceMate server.
3. The audio is sent in short pieces to a speech-recognition service (Cohere, Groq, or a model on the server computer), and the resulting text is sent to language-model services (Groq, Google Gemini, or a model on the server computer) to write a summary and suggest tasks and decisions. The [Privacy Policy](privacy-policy.md) lists them.
4. The transcript names you as the speaker of your lines. Your project's members can read it. The meeting's Host and your project's Leader and Co-Leaders can also see that you agreed, whether your recorder is running, and whether your audio is missing from a transcript.
5. The AI makes mistakes. Its suggestions become official only when your project's Leader, a Co-Leader or a Member given permission to review approves them.

**If you withdraw**

- TraceMate stops recording you **at that moment**, also during a meeting that is running.
- Audio recorded **before** you withdrew is **kept and used** to make that meeting's transcript and summary. It is not deleted when you withdraw. To ask for it to be deleted, write to [CONTACT EMAIL].
- During a meeting that is running, its Host and your project's Leader and Co-Leaders can see on their meeting panel that you withdrew.
- You can agree again later. If a meeting is running, recording continues in the same meeting recording, and the time in between is not recorded.

**Pausing without withdrawing.** In a meeting you can use the **privacy stop** to stop your own recording at once. Your consent does not change, and recording starts again only when you allow it.$policy$);
