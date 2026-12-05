# TraceMate demo story

This is the target for the first integrated demo. The repository currently provides the desktop shell and API health check. The recording, processing, and collaboration workflow below is planned.

## Essential path

Use two laptops, two seeded test accounts, one project and a short scripted meeting. One account acts as project leader and reviewer for the demo, subject to approval of the permission model. Use synthetic meeting content with one clearly assigned task, one decision, an ambiguous deadline and short Egyptian Arabic, English and code-switched segments.

1. The leader signs in, creates a project, adds the second test account, and creates and starts a meeting.
2. Both users join through TraceMate desktop. The clients display the recording and processing notice. Each user actively grants consent on their own device.
3. Each consenting client requests microphone access and captures its local track. The proposed independent recording mode offers a visible manual pause and requires approval of the notice and privacy behavior. A user who declines can join without recording. [Mute behavior](decisions/002-mute-observations.md) and [unknown signals](decisions/003-unknown-mute.md)
4. Each client uploads ordered chunks and displays server-confirmed progress. The leader ends the meeting. Each client seals its own manifest, and the server checks coverage independently. [Recording lifecycle](architecture/SYSTEM_ARCHITECTURE.md#meeting-and-recording-lifecycle)
5. Once upload coverage is verified, the leader requests processing. The server transcribes the tracks and aligns the segments on a meeting timeline with source-participant attribution.
6. Extraction proposes reviewable items with transcript evidence. The reviewer opens the supporting segments, checks the proposed task against the discussion, edits an ambiguous item where the evidence allows it, and approves the confirmed task. Reject an unsupported suggestion if one is present. Exercise rejection with a labeled test fixture if the model produced only supported suggestions.
7. The approved task appears once on the project task board. The meeting summary and project dashboard show approved information and identify any recording gaps.

## Demo acceptance

Use the live prototype for every essential step. Verify consent for both tracks, finalized uploads, speaker attribution, evidence links, review history, approved-task provenance, and the summary. If a track is missing, identify it explicitly. A partial processing option requires approval of the policy in ADR 005. A failure to capture both tracks means the primary two-track demo path did not pass.

## Optional enhancements

Demonstrate an upload retry, a recovered local session, keyboard shortcuts, participant invitation delivery, or a visible overlap marker once the essential path is reliable. A pre-recorded fixture may support troubleshooting or a clearly labeled fallback demo.

## Outside the initial demo

Conferencing integrations, platform-specific automatic mute parity, fully automatic diarization across mixed-room audio, enterprise sign-on, production-scale orchestration, and shipping installers are later work.
