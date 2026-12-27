# ADR 045 · Internal beta installers

**Status** Requested by the maintainer on 2026-12-27 and implemented in the same task. Checked on macOS. On Windows a hosted runner builds, installs and starts the app, and nothing else has been tried. [FR-036](../requirements/SRS.md#fr-036) and [FR-023](../requirements/SRS.md#fr-023) apply. It narrows one rule of [ADR 002](002-mute-observations.md) and [ADR 042](042-default-mute-only.md): the Zoom Desktop checks are no longer development only, they also run in the internal beta.

## Context

Teammates could run TraceMate only from a checkout, with Node.js, a terminal and environment variables. The team needs an app to install, connected to the team server ([ADR 019](019-leader-hosted-deployment.md)) over Tailscale, with the Zoom check on.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B1  | A beta is a build mode (`electron-vite build --mode beta`), and [`build-profile.ts`](../../apps/desktop/src/main/build-profile.ts) is the only place that reads it. What it turns on is fixed when the app is compiled. `npm run dev`, `npm start` and `npm run build` are unchanged and write to their own folder.                                                                                                                                    |
| B2  | A beta talks to one server, compiled in. It ignores `TRACEMATE_API_URL`, so nothing on a teammate's computer can send audio elsewhere. The address comes from `apps/desktop/.env.beta`, which Git ignores, or from a repository variable, because the repository can be read by people outside the team. The build stops without a valid HTTPS origin.                                                                                                 |
| B3  | The Zoom checks for macOS and Windows are compiled into the beta and run in every Zoom meeting, with the one behaviour of ADR 042. On macOS TraceMate asks for the Accessibility permission once per run, when the participant is in a Zoom meeting room. Refusing leaves the check unknown: recording continues with the notice. Other production builds still do not contain these helpers.                                                          |
| B4  | Electron Forge packages the app, and only `out/` and a small `package.json` go into it. Developer tools and Reload are off, because a reload ends a recording. Fuses turn off running the app as Node.js and its inspector, and make it run only its own unmodified archive.                                                                                                                                                                           |
| B5  | The beta has its own name, bundle ID (`org.tracemate.desktop.beta`) and profile folder, so it never shares a journal or a sign-in with a development run.                                                                                                                                                                                                                                                                                              |
| B6  | Consent, authorization, the Privacy stop and every recording rule are the same code as in development. The beta changes no server and no data format.                                                                                                                                                                                                                                                                                                  |
| B7  | Updates come only from `/desktop-updates` on the team server, over HTTPS inside the tailnet. They need no token, so none is in the app. TraceMate downloads in the background and never restarts itself: an update is used at the next start, so it cannot end a recording. Windows needs no certificate for this, but it has not been run. macOS updates itself only when a certificate signed the app, so an ad-hoc build does not look for updates. |
| B8  | When the server cannot be reached the app says what a teammate can do: connect Tailscale when the server's name is unknown, or ask the person who runs the server when Tailscale answers and the server does not.                                                                                                                                                                                                                                      |

## Signing

| macOS signature                      | First start                               | Permissions after an update | Keychain question after an update | Updates itself |
| ------------------------------------ | ----------------------------------------- | --------------------------- | --------------------------------- | -------------- |
| Ad-hoc (today)                       | Blocked until **Open Anyway**             | Asked again                 | Yes                               | No             |
| Self-signed certificate, no cost     | Blocked until **Open Anyway**             | Expected to stay            | Yes                               | Yes            |
| Apple Developer ID, USD 99 each year | Opens after a normal question (notarized) | Expected to stay            | Not expected                      | Yes            |

A trial on 2026-12-27 with a throwaway self-signed certificate updated 0.1.1 to 0.1.2 from a local feed. The keychain still asked again, because macOS ties keychain access to an Apple team, and the app shows no window until the person answers. The Developer ID row and the permission column were not tested.

Windows installers are unsigned, so SmartScreen warns at the first run. An OV or EV code signing certificate, or Azure Trusted Signing, removes the warning over time.

## Alternatives

- **GitHub Releases as the update channel.** A private repository needs a token in the app, which is not acceptable. A public one publishes the installers to everyone.
- **Read the settings from environment variables in the installed app.** Teammates would have to set them, and any program could redirect the audio.
- **Forge's DMG maker.** It needs two native modules with install scripts, which this repository does not run. A small maker calls the system's `hdiutil` instead.

## Consequences

- The Zoom check reaches people who are not developers before its platform acceptance is complete. It covers English Zoom only, and ADR 042 describes what happens when Zoom cannot be read.
- Whoever controls the team server controls the updates. That computer already receives the audio.
- An installer works only while it matches the server. Update the server first when both change.
