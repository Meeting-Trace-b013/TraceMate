# ADR 038 · Realtime events

> [ADR 040](040-meeting-host-authorization.md) supersedes this decision where it assigns meeting powers or meeting consent notifications by project role. ADR 037 continues to govern account consent and consent windows.

**Status** Implemented for FIX-07 on 2026-12-16, on the maintainer's instruction that every change must appear the moment it happens. Automated checks pass, and the built Electron app showed the changes without a refresh ([evidence](../TEST_STRATEGY.md#realtime-updates-fix-07)). Not verified on physical devices. Team approval was not recorded until the maintainer accepted it on 2026-12-23 (below). [ADR 037](037-account-recording-consent.md) records the consent redesign (proposed). It builds on [ADR 012](012-account-sessions.md) (the session and the auth hook), [ADR 014](014-project-authorization.md) (who may read what) and [ADR 029](029-leader-live-status.md) (the Live status poller). It amends the "REST and polling" draft in the [contract notes](../api/CONTRACT_NOTES.md#realtime-events-fix-07). [FR-019](../requirements/SRS.md#fr-019)and [NFR-002](../requirements/SRS.md#nfr-002) apply.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Context

Manual testing in December 2026 found that most screens were only as fresh as the last time someone pressed Refresh:

1. A member waiting in a meeting room did not see the meeting start or end.
2. A project that someone lost or gained stayed on the other person's screen until the list was read again.
3. A newly added member did not see the project until the Projects page reloaded.
4. A change on the Members page did not reach other devices.
5. A role change did not reach the person whose role changed, so the navigation and the buttons kept the old role.

Only the Live status panel and the processing job were fresh, and only because each polled every 5 s and 3 s. Polling every screen would be slow, would load the API with idle requests and would still lag by seconds.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Status      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| E1  | One server-sent-events stream per signed-in desktop: `GET /api/v1/events`, behind the ADR 012 auth hook. It was chosen over WebSocket because traffic flows one way, it needs no new dependency and it passes through proxies as ordinary HTTP.                                                                                                                                                                                                                                                                                                                                                                            | Implemented |
| E2  | A signal says that something changed and carries no data: `{topic, projectId?, meetingId?}`. The client reads the new state from the normal routes, which apply the caller's role. The stream therefore cannot leak a name, a role, a count or a consent state, and it needs no privacy review per field.                                                                                                                                                                                                                                                                                                                  | Implemented |
| E3  | The topics are `projects`, `members`, `meetings`, `attendance`, `processing` and `consent` (added by ADR 037). Adding one is a code change that must also name its audience.                                                                                                                                                                                                                                                                                                                                                                                                                                               | Implemented |
| E4  | The audience is decided when the signal is sent, from the membership table, and only among the accounts that have a stream open. `meetings`, `members` and `processing` reach every member of the project. `attendance` reaches Leaders and Co-Leaders, as `attendance.read` does (amended: today `attendance` and `meeting-consent` reach the current Host, the Leader and every Co-Leader, [below](#amended-by-adr-040-feat-07-and-feat-08)). `projects` reaches the account that was added or that created a project. A member whose role just changed also hears `members` for that project, whatever the new role is. | Implemented |
| E5  | Signals are sent after the change is committed, never inside the transaction, and never delay or fail the request. A failure to send is logged without detail and costs nothing: the client reads again at its next signal or reconnect.                                                                                                                                                                                                                                                                                                                                                                                   | Implemented |
| E6  | Nothing is replayed. Every time the stream connects the desktop makes a `resync` signal for its own screens, and each screen reads again. This repairs anything missed while the stream was down and removes any need for a server-side buffer or event IDs the client must remember.                                                                                                                                                                                                                                                                                                                                      | Implemented |
| E7  | The first signal of a kind for one project or meeting is sent at once. Repeats within 250 ms merge into one more. A burst never delays the first change and never floods a slow screen.                                                                                                                                                                                                                                                                                                                                                                                                                                    | Implemented |
| E8  | Heartbeat, limits and shutdown. A comment line every 5 s ([was 15 s](#faster-notice-of-lost-connections-2026-12-25)). The session is checked every 30 s and the stream ends when it was revoked or expired. At most eight streams per account: the oldest ends, not the new one. A stream more than 64 KB behind is closed and reconnects. `preClose` ends every stream so shutdown does not wait for a keep-alive.                                                                                                                                                                                                        | Implemented |
| E9  | The desktop holds the stream in Electron main with the token, forwards validated signals to the trusted renderer over one channel, and reconnects after 1 s doubling to 3 s with jitter, at once when the network returns. A stream silent for 12.5 s is dropped ([were 15 s and 45 s](#faster-notice-of-lost-connections-2026-12-25)). The renderer has one method, `onRealtimeSignal`, and cannot open the stream or read a token.                                                                                                                                                                                       | Implemented |
| E10 | The timed reads stay as a fallback: the Live status poll (5 s) and the processing job read (3 s). A signal makes them read now, at most every 400 ms and 500 ms. If the stream is down, the screens behave as they did before.                                                                                                                                                                                                                                                                                                                                                                                             | Implemented |
| E11 | A project page whose project is no longer open to the account sends the user back to the project list with the notice "You no longer have access to that project." instead of keeping a page the server refuses.                                                                                                                                                                                                                                                                                                                                                                                                           | Implemented |
| E12 | The hub lives in the API process. One API instance is assumed, as for the lease sweep's single timer. More than one would need the signals to cross processes, for example with PostgreSQL `LISTEN` and `NOTIFY`, which the platform already has. That is not built.                                                                                                                                                                                                                                                                                                                                                       | Open        |

## What sends what

| Change                                                                       | Signal                                                                | Who hears it                                                           |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A project is created                                                         | `projects`                                                            | The creator, on every device                                           |
| A member is added, given another role or transferred leadership              | `members` and, to that account, `projects`                            | Every member of the project, and both affected accounts for a transfer |
| A meeting is scheduled, started or ended                                     | `meetings`                                                            | Every member of the project                                            |
| A participant joins, gives or withdraws consent                              | `attendance`                                                          | Leaders and Co-Leaders                                                 |
| A recorder opens or seals a session, or changes state                        | `attendance` (a heartbeat that only moves the counters sends nothing) | Leaders and Co-Leaders                                                 |
| Processing is requested, rerun, claimed, advanced, finished, failed or swept | `processing`                                                          | Every member of the project                                            |
| The account grants or withdraws recording consent in Settings (ADR 037)      | `consent`, and `attendance` for each meeting record it changed        | The account's own streams, and Leaders and Co-Leaders of the project   |

Lease heartbeats from a worker and audio chunk uploads send nothing: no one can see them, and there are many.

## The desktop

The stream is started at launch, restarted after a sign-in or registration and stopped at sign-out and quit. A 401 ends the sign-in, as any rejected request does. Electron main also asks the Live status poller to read now when an `attendance` or `meetings` signal arrives, so the leader's panel updates at once.

| Screen                         | Reads again on                                                     |
| ------------------------------ | ------------------------------------------------------------------ |
| Projects                       | `projects` and `members`                                           |
| A project's meetings           | `meetings` for the project                                         |
| Members                        | `members` for the project                                          |
| Meeting room                   | `meetings` for the meeting                                         |
| Workspace (role, name, access) | `members` and `projects` for the project                           |
| Finalize                       | `meetings`, `attendance` and `processing` for the meeting          |
| Results                        | `processing` for the meeting                                       |
| Processing job, Live status    | `processing`, and `attendance` and `meetings`, then the timed read |

A signal read is quiet. It shows no spinner and no error, keeps the list on screen if it fails, and a signal that arrives during a read causes one more read after it, not one per signal.

## Security

- The stream needs a valid session. Revoking the session, signing out or letting it expire ends the stream within 30 s, and a new stream with that token is refused with 401.
- A client chooses nothing about its audience. The server reads the membership table when it sends, so a person who was just demoted stops hearing `attendance` for that project.
- A signal holds only a topic and two IDs, which the client could already read. An outsider hears nothing about a project.
- The token stays in main. The renderer cannot start, stop or read the stream. Main parses each frame, drops any topic it does not know and any ID that is not a UUID, and copies no other field.
- Logs carry outcome classes and status codes only.

## Amended by ADR 040, FEAT-07 and FEAT-08

[ADR 040](040-meeting-host-authorization.md) moved `attendance` and `meeting-consent` from Leaders and Co-Leaders to the current meeting Host. FEAT-07 (2026-12-22) adds the project Leader to that audience, because the Leader sees the [meeting panel](040-meeting-host-authorization.md#meeting-panel-as-delivered-feat-07-2026-12-22) too, and FEAT-08 adds the Co-Leader for the [same reason](040-meeting-host-authorization.md#co-leader-meeting-powers-feat-08-2026-12-22). Whether a member's TraceMate is running is read from stored app presence, not from this stream. A microphone readiness change sends `attendance`, and an account consent change also sends `meeting-consent` to the panel of each live meeting the person has not joined. The rows above keep the original audience as history.

## Tasks and reviews (2026-12-23)

The task board adds two topics, both with a `projectId`. `tasks` reaches every member of the project, as `tasks.read` does, after a task is created or changed and after an approval creates or links a task. `reviews` reaches only the project's reviewers, as `reviews.read` does: the Leader, every Co-Leader and each Member with a review grant. It is sent after every review write and whenever a processing job of the project changes, because a finished job can bring new suggestions. A Member without a grant hears no `reviews` signal.

Since 2026-12-27 an approval sends `reviews` to every member of the project, because the Insights page shows approved items to all of them. An edit, a rejection and a processing change still reach reviewers only. The signal says nothing about the item.

## Faster notice of lost connections (2026-12-25)

The maintainer asked that whatever happens on one side shows fast on the others. Every change that others can see already sent a signal at once. Four cases were still slow, because they concern a connection that is gone or a report that was never sent:

| Case                                              | Before                                          | Now                                                                                                                           |
| ------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| The Host stops recording and another laptop stops | The panel kept Recording for up to 20 s         | That laptop reports Idle at once ([ADR 028](028-recorder-presence.md))                                                        |
| A stream died without an error                    | Up to 45 s with frozen screens                  | 12.5 s: two and a half missed comment lines                                                                                   |
| Reconnecting after an outage                      | A wait of up to 15 s, and an attempt could hang | At most 3 s, and an attempt without an answer ends after 5 s. At once when the system reports the network back, on every page |
| Someone lost their connection                     | 20 s for a recorder, 45 s for anyone else       | **Connection lost** in the panel once their last report is 12 s old, read every 5 s                                           |

- **The pace is told.** The `ready` frame carries `heartbeatMs`. A desktop on an older server gets none and keeps the 45 s limit, and an older desktop ignores it.
- **Connection lost only informs.** A TraceMate now reports every 5 s instead of 15 s, and the roster adds `connectionLost`. The 45 s for a takeover and a disconnected stay, the 60 s for the automatic Host change and the 20 s for No signal are unchanged. A desktop that still reports every 15 s can show the mark for a few seconds between two reports until it is updated.
- **Who hears it is unchanged.** `attendance` still reaches only the panel's readers. A Member who is not the Host has no screen that shows other people's state.

## Not decided here

- **Member removal.** The product has no way to remove a member or to leave a project ([ADR 014](014-project-authorization.md)). The workspace now handles the loss of access safely (E11), and `members` signals will carry a removal when one is built. Whether and how members are removed belongs to the maintainer. Since [ADR 039](039-project-leadership.md) the Leader removes members and the removal publishes `members` signals. No one leaves a project on their own (maintainer decision of 2026-12-22).
- **Several API instances** (E12).
- **Consent and recording signals.** The `consent` signal of [ADR 037](037-account-recording-consent.md) is sent from the [server part of FEAT-02 and FEAT-03](037-account-recording-consent.md#feat-02-and-feat-03-server-part-as-delivered-2026-12-16): it names no project or meeting and reaches only the account's own streams. The desktop listens since FEAT-03 (2026-12-17, [desktop part](037-account-recording-consent.md#feat-03-desktop-part-as-delivered-2026-12-17)): Settings and the meeting room read again, and Electron main checks the recording authorization at once. Its topic parser had a fixed list without `consent` and dropped the signal; fixed there. A withdrawal delivered from this computer's outbox raises the same signal locally. The leader's Start Recording will add a topic through the same mechanism.

## Evidence

[API hub tests](../../apps/api/tests/events-hub.test.ts), [stream tests over real HTTP](../../apps/api/tests/events.integration.ts), the realtime section of the [worker API tests](../../apps/api/tests/worker-api.integration.ts), [parser and validation tests](../../apps/desktop/tests/realtime-signal.test.ts), [client tests](../../apps/desktop/tests/realtime-client.test.ts), [IPC tests](../../apps/desktop/tests/realtime-ipc.test.ts), [poller tests](../../apps/desktop/tests/live-status-poller.test.ts), [screen tests](../../apps/desktop/tests/realtime-views.test.tsx) and [processing job tests](../../apps/desktop/tests/processing-realtime.test.tsx). [OpenAPI](../api/openapi.yaml) and the [contract notes](../api/CONTRACT_NOTES.md#realtime-events-fix-07) describe the route.
