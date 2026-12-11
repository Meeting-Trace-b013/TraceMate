# TraceMate demo story

This planned demonstration follows two consenting participants from their own microphones through approved work and project chat. The current repository implements the desktop and API foundation. Track case results in the [test protocol](TEST_STRATEGY.md#two-laptop-protocol).

## Essential path

1. Use disposable accounts, two laptops and a scripted Arabic, English and mixed-language meeting. An owner creates the project, sets its language preferences and assigns roles. A leader schedules and starts the meeting.
2. Each participant joins, selects their own microphone and conferencing app, reads the notice and grants consent independently. Demonstrate joining without recording on decline. The live recorder view shows level, recording time, mute checks and upload counts. Each laptop reports its recorder state every five seconds (Task 3.3), and the leader opens **Live status** on the meeting to see each participant by name as Recording, Paused, Idle or No signal after twenty seconds without a report, with consent, meeting app, mute mode and the upload counts each laptop reports (Task 3.8, [test strategy](TEST_STRATEGY.md#leader-live-status-panel-task-38)). The panel shows Paused without its reason until Task 3.9, and its waiting total comes from heartbeats, so it is not the final "all recordings are in" check.
3. Compare Default and Strict on a supported meeting client. A known mute pauses under both policies and clears automatically when conditions allow. With a conferencing observation unavailable and other checks passing, Default can capture speech the conference does not receive. Strict pauses. Demonstrate that manual Pause and Stop still hold after a mute clears.
4. Each laptop journals its own 16 kHz mono FLAC chunks in SQLite and uploads with receipts. Withhold one chunk across a disconnect. End the meeting and show why Finalize & process waits. Reconnect, finish uploading, verify the digest and confirm both manifests. Show a crash recovery in a separate run. The recovered client preserves saved chunks and stays idle.
5. The leader requests processing. Follow stage progress and compare the synchronized transcript to the prepared cues. Show the two real voices during an overlap and the playback evidence used to check duplicate pickup. Correct a transcript line and inspect its original.
6. A permitted reviewer inspects the six extraction types across the script and labeled fixtures, resolves a warning where there is evidence, and accepts or rejects the item. Show that approving a TASK creates one linked board task and notification. Verify a normal member cannot approve. Demonstrate member status updates on their own task, task history, My tasks, the dashboard and an approved decision.
7. Ask project chat a supported question, a follow-up and a question without evidence. Open the exact source for the supported answer and show abstention on the unsupported one. Compare the chat's account/project scope with a second account.

## Demo acceptance and evidence

Pass the core path using the two live participant tracks. Compare consent events, mute and manual markers, chunk hashes, recovered state, start/end cue alignment, overlap, playback and review/board outcomes with the [acceptance scenarios](TEST_STRATEGY.md). Label fixture-backed steps, unavailable platform cases and unverified outcomes. A recording gap remains visible. The approved finalization path waits for all expected uploads. Any partial-input alternative requires a separate decision. [ADR 005](decisions/005-upload-coverage.md)

Run the platform mute and packaging matrix, worker fallbacks, retention stages and permissions separately using reproducible evidence. Keep test audio private. [Requirements traceability](requirements/TRACEABILITY.md)
