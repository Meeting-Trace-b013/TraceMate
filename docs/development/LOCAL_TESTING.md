# Run TraceMate on one Mac

[`scripts/dev/tm.sh`](../../scripts/dev/tm.sh) runs the backend in Docker and opens one app window per participant. Each window has its own profile and account, so one Mac can act as several people in a meeting.

## Before the first run

You need Docker Desktop, Node.js 24, npm 11 and the Xcode Command Line Tools. The helper supports macOS only. Run every command from the repository root.

Install the packages once, and again whenever `package-lock.json` changes:

```sh
npm install
```

To have finalized meetings transcribed and summarised, `services/speech-worker/.env` needs the provider keys and this line:

```
TM_ALLOW_PROVIDERS=1
```

This sends meeting audio to third-party providers such as Groq. Only record people who know that. Never commit this file.

The backend is the [disposable development stack](DEPLOYMENT.md) (`tracemate-quick-dev`). All checkouts on one Mac share its database, but each has its own `infra/.env.quick`, so always start it from the same checkout.

## Run the app

1. Open Docker Desktop and wait until it is ready.
2. Run:

   ```sh
   ./scripts/dev/tm.sh start
   ```

This starts the backend, builds the desktop app and opens two windows:

- **leader** uses your real microphone.
- **member** uses a fake microphone that plays a test sound.

## Try a meeting

1. Register a different account in each window (first run only). Accept the terms, the privacy policy and recording consent.
2. In the leader window, create a project and add the member's email under **Members**.
3. In the leader window, create a meeting and select **Start meeting**. The leader is now its Host.
4. In both windows, open the meeting, choose a meeting app and select **Join meeting**.
5. In the Host window, select **Start recording**. Both windows start recording by themselves.
6. Select **Stop recording**, then **End meeting** in the Host window. **Privacy stop** stops one window on its own until **Record again**.
7. When the uploads finish, select **Finalize & process** for the meeting in the Host window and start processing. Only the current Host finalizes ([ADR 040](../decisions/040-meeting-host-authorization.md)).

## Commands

| Command                       | What it does                                        |
| ----------------------------- | --------------------------------------------------- |
| `./scripts/dev/tm.sh start`   | Start the backend, build the app, open both windows |
| `./scripts/dev/tm.sh open`    | Open both windows without rebuilding                |
| `./scripts/dev/tm.sh leader`  | Open only the leader window                         |
| `./scripts/dev/tm.sh member`  | Open only the member window                         |
| `./scripts/dev/tm.sh member2` | Open a second member window                         |
| `./scripts/dev/tm.sh backend` | Start or update the backend                         |
| `./scripts/dev/tm.sh build`   | Rebuild the desktop app                             |
| `./scripts/dev/tm.sh test`    | Run lint, format check, typecheck and unit tests    |
| `./scripts/dev/tm.sh status`  | Show the containers and API health                  |
| `./scripts/dev/tm.sh logs`    | Follow the API and worker logs (Ctrl+C to leave)    |
| `./scripts/dev/tm.sh stop`    | Stop the backend and keep its data                  |

## After changing code

- **Desktop:** quit the windows with Cmd+Q, then run `./scripts/dev/tm.sh build` and `./scripts/dev/tm.sh open`. Closing a window is not enough, because the app keeps running.
- **API or worker:** run `./scripts/dev/tm.sh backend`.

## If something goes wrong

| Problem                                | Fix                                                                                                                                                                                                                           |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Docker is not running"                | Open Docker Desktop, wait, then try again.                                                                                                                                                                                    |
| The app says the server is unavailable | Run `./scripts/dev/tm.sh status`. If the API is not healthy, run `./scripts/dev/tm.sh backend`.                                                                                                                               |
| A window does not open                 | It may already be running. Otherwise read `~/.tracemate-dev/<name>/app.log`, for example `~/.tracemate-dev/leader/app.log`.                                                                                                   |
| The microphone is blocked              | Allow the terminal app or Electron in System Settings > Privacy & Security > Microphone, then reopen the window.                                                                                                              |
| Meetings are not processed             | Wait about a minute after starting the backend. If the worker shows "Restarting" in `./scripts/dev/tm.sh status`, check `TM_ALLOW_PROVIDERS=1` and the keys, then run `./scripts/dev/tm.sh backend`.                          |
| `migrate` fails with exit 1            | Run `docker logs tracemate-quick-dev-postgres-1`. "Password authentication failed" means `infra/.env.quick` no longer matches the existing database. Restore the file that created it, or set the database password to match. |

## What one Mac cannot test

Separate voices, clock sync between computers, real network loss and independent system mute need two machines. Before a demo, follow the [two-laptop guide](TWO_LAPTOP_ACCEPTANCE.md).
