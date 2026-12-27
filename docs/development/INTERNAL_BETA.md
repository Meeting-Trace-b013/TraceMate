# Internal beta

Install TraceMate Beta, or build and publish it. [ADR 045](../decisions/045-internal-beta.md) records the decisions.

## Install (teammates)

You need Tailscale, signed in and connected, with the team server shared with you. You do not need Node.js, Docker or a terminal.

### macOS 13 or later

1. Open the `.dmg` for your Mac: **apple-silicon** for M1 or later, **intel** for older Macs. Drag **TraceMate Beta** to **Applications**.
2. Open it. macOS says that it could not verify the app. Choose **Done**, then open **System Settings → Privacy & Security**, scroll down and choose **Open Anyway**.
3. Sign in with your TraceMate account, or create one.
4. When a meeting starts, allow the **microphone**. In a Zoom meeting, macOS also asks for **Accessibility**: turn on **TraceMate Beta** in the list that opens. TraceMate uses it only to read whether Zoom shows you as muted.

After an update macOS may ask for your login password to use **TraceMate Beta Safe Storage**. TraceMate has no window until you answer. Choose **Always Allow**. If the Zoom check says that Accessibility is unavailable, remove **TraceMate Beta** from the Accessibility list with **−** and add it again.

### Windows 10 or 11 (64-bit)

1. Run the `-windows-x64-setup.exe` file. If SmartScreen appears, choose **More info**, then **Run anyway**. It installs for your account only and starts TraceMate Beta.
2. Sign in. If the microphone does not work, turn on **Settings → Privacy & security → Microphone → Let desktop apps access your microphone**.

### Zoom

- Set Zoom to **English**. The check does not read other languages yet.
- Keep the meeting controls visible, mainly on Windows, where a hidden toolbar cannot be read.
- Choose **Zoom** when you join the meeting in TraceMate.

### If it does not connect

| Message                                                    | What to do                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------- |
| Tailscale is not connected                                 | Open Tailscale and connect, then **Check again**.             |
| Tailscale is connected, but the team server is not running | Ask the person who runs the server.                           |
| TraceMate cannot reach the team server                     | Check Tailscale first. If it is connected, the server is off. |

Recordings already on your computer stay there and upload when the server is back.

**Removing the app keeps your recordings folder.** It is `~/Library/Application Support/TraceMate Beta` on macOS and `%APPDATA%\TraceMate Beta` on Windows. Delete it yourself only after everything has uploaded.

## Build

Build each installer on its own system. The server must run the same commit, or a compatible one, before teammates install.

1. Copy `apps/desktop/.env.beta.example` to `apps/desktop/.env.beta` and set the server's HTTPS address. Never put a secret there: it ends up in the installer.
2. Raise `betaVersion` in `apps/desktop/package.json`. Use three plain numbers. The updater orders versions by them.
3. Run:

```sh
npm ci
npm run beta:make
npm run beta:check -w @tracemate/desktop
```

The installers are in `apps/desktop/beta-build/release/make/`. `beta:check` inspects the packaged app: its contents, that it holds no secret, its fuses, signature and helpers, and that it starts and opens its journal.

**Windows.** Run the same commands on Windows, or use the [Desktop beta installers](../../.github/workflows/desktop-beta.yml) workflow, which also installs the app silently and starts it. It needs GitHub Actions to be enabled and the repository variable `TRACEMATE_BETA_API_ORIGIN`. Whoever can read the repository can download its artifacts.

### Sign for macOS

| Variable                       | Value                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `TRACEMATE_MAC_SIGN_IDENTITY`  | The certificate's name in the keychain, self-signed or `Developer ID Application: …`        |
| `TRACEMATE_MAC_NOTARY_PROFILE` | With a Developer ID, the `notarytool store-credentials` profile. The app is then notarized. |

To make a self-signed certificate, use **Keychain Access → Certificate Assistant → Create a Certificate**, type **Code Signing**. Keep it: a build signed with another one cannot update the installed app. [ADR 045](../decisions/045-internal-beta.md#signing) compares the options.

## Publish an update

The app reads `https://<server>/desktop-updates/<platform>/<arch>/` one minute after it starts and every four hours. Nothing is published until this is set up on the server:

1. Make a folder with `win32/x64`, `darwin/arm64` and `darwin/x64`.
2. Copy into `win32/x64` everything from `make/squirrel.windows/x64/`. Keep the earlier `.nupkg` files.
3. For macOS, copy each `make/zip/darwin/<arch>/` folder. It exists only for a build signed with a certificate.
4. Serve the folder read-only on the server's loopback address with any static file server, and add it beside the API: `tailscale serve --bg --https=10000 --set-path=/desktop-updates http://127.0.0.1:<port>`. The path stays inside the tailnet.

Copy the packages first and `RELEASES` or `RELEASES.json` last, so that no app reads a list whose package is missing.
