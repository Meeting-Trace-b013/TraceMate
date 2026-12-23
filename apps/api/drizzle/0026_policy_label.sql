-- DOC-22: the maintainer asked on 2026-12-23 for the Terms and the recording
-- notice to name the Settings page as the app does, "Privacy & recording".
-- Nothing else in either text changed. Earlier versions stay. Seed text:
-- docs/legal, word for word; apps/api/tests/legal-text.ts fails if the stored
-- text and the files differ.
INSERT INTO "policy_documents" ("kind", "version", "text") VALUES ('terms', 'terms-v4', $policy$## 1. What TraceMate is

TraceMate helps a project team record what its members say in a meeting, turn it into a transcript and a summary, and suggest tasks and decisions for the team to review. It is a university graduation project, run by the TraceMate graduation project team ("we"). It is provided for study and project work, **as is**, and it may change, stop working or be shut down.

By creating an account you agree to these terms. If you do not agree, do not create an account.

## 2. Your account

- You must be at least 18 years old.
- Give a real email address and keep your password to yourself. You are responsible for what happens under your account.
- Tell us at tracemate2@gmail.com if you think someone else is using it.

## 3. Projects and roles

Your account belongs to one or more projects. In each project you have one role: **Leader**, **Co-Leader** or **Member**. The role decides what you can do and see. A Member can also be given permission to review the AI's suggestions. Each meeting also has a **Host**, who starts and ends it and starts its group recording. The Host and the project's Leader and Co-Leaders can see who in a meeting has agreed to recording, whether each person's recorder is running, and whose audio is missing from a transcript. Other Members cannot. The Privacy Policy explains this in more detail.

## 4. Recording

- TraceMate records **only your own microphone**, only on your own computer, and only when **your recording consent is on** and the meeting's Host has started its group recording.
- You give or withdraw recording consent separately from these terms, in **Settings → Privacy & recording**. You agree to recording consent when you create your account because recording is what TraceMate is for. If you withdraw it, you keep your account, and you can still attend meetings, read results and work on tasks without being recorded.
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
- You can stop using TraceMate at any time. Closing an account and removing its data is requested at tracemate2@gmail.com and is handled as the Privacy Policy describes.

## 9. No guarantee and limits on our responsibility

TraceMate is a student project. We do not promise that it will be available, accurate or free of errors, or that audio and text will never be lost. To the extent the law allows, we are not responsible for loss that comes from using it.

## 10. Law and contact

These terms are governed by the laws of the Arab Republic of Egypt. Questions: tracemate2@gmail.com.$policy$);
--> statement-breakpoint
INSERT INTO "consent_notices" ("version", "text") VALUES ('recording-v5', $policy$**Recording and AI processing**

Recording is what TraceMate is for, so you need to agree to the following to create an account. You can change your mind at any time in **Settings → Privacy & recording**. If you withdraw, you keep your account and can still attend meetings, read results and work on tasks, and you are not recorded.

If you agree:

1. When the meeting's Host starts the group recording in a meeting you have joined, TraceMate records **only your own microphone**, on your own computer, as a separate audio track. You do not need to press anything. It does not record anyone else. It pauses while it can see that you are muted. **If it cannot tell whether you are muted**, for example because your meeting application cannot be read, it keeps recording and tells you so on screen.
2. The track is uploaded to your project's TraceMate server.
3. The audio is sent in short pieces to a speech-recognition service (Cohere, Groq, or a model on the server computer), and the resulting text is sent to language-model services (Groq, Google Gemini, or a model on the server computer) to write a summary and suggest tasks and decisions. The [Privacy Policy](privacy-policy.md) lists them.
4. The transcript names you as the speaker of your lines. Your project's members can read it. The meeting's Host and your project's Leader and Co-Leaders can also see that you agreed, whether your recorder is running, and whether your audio is missing from a transcript.
5. The AI makes mistakes. Its suggestions become official only when your project's Leader, a Co-Leader or a Member given permission to review approves them.

**If you withdraw**

- TraceMate stops recording you **at that moment**, also during a meeting that is running.
- Audio recorded **before** you withdrew is **kept and used** to make that meeting's transcript and summary. It is not deleted when you withdraw. To ask for it to be deleted, write to tracemate2@gmail.com.
- During a meeting that is running, its Host and your project's Leader and Co-Leaders can see on their meeting panel that you withdrew.
- You can agree again later. If a meeting is running, recording continues in the same meeting recording, and the time in between is not recorded.

**Pausing without withdrawing.** In a meeting you can use the **privacy stop** to stop your own recording at once. Your consent does not change, and recording starts again only when you allow it.$policy$);
