# ADR 023 · Desktop recording persistence

**Status** Proposed for team review. Task 2.10 implements the journal covered by [FR-022](../requirements/SRS.md#fr-022) and [ADR 004](004-local-recovery.md).

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## SQLite runtime and ownership

Use Electron main's built-in `node:sqlite` on the locked Electron 45.6.0 runtime, which embeds Node 24.23.0. The synchronous database calls perform short indexed statements and transactions. File reads and writes use asynchronous filesystem APIs. The Electron install supplies SQLite. An external native binding would add ABI rebuilds and ASAR unpacking, and a WebAssembly binding would add a runtime asset and a separate durability path. The existing build uses electron-vite. The Task 2.10 package smoke bundles its output into `resources/app.asar` and launches the platform Electron binary. [Node 24 SQLite API](https://nodejs.org/docs/latest-v24.x/api/sqlite.html), [Electron release](https://releases.electronjs.org/release/v45.6.0), [Electron packaging](https://www.electronjs.org/docs/latest/tutorial/application-distribution)

One Electron instance owns each profile, journal and audio directory. The main process pins the API origin at launch and takes the account, meeting and participant from the verified consent lease. The account binding also expires if the authenticated session changes. Chunk writes use the session created from that lease. The journal indexes recording sessions by API origin, account, meeting and participant. Files are further partitioned by a hash of the origin and by account. Task 2.11 exposes scoped recovery summaries and an Open folder action that delegates to the system file browser from main. The renderer never receives filesystem paths. Local audio is protected by the OS profile and associated permissions. Application-level encryption, quotas, and retention remain open.

## Write and startup order

1. Insert a recording session before accepting audio. For each encoded chunk, commit the first-sample estimate and a staged row containing its timing, byte length, relative path and SHA-256. SQLite uses foreign keys and synchronous rollback-journal commits.
2. Exclusively create the same-directory partial file, write and flush the FLAC, then rename it to the final filename. Flush the directory around publication on POSIX. Windows flushes the file and uses the same-directory rename. Keep intent and files when any step fails.
3. Mark the file available in SQLite before reporting it as saved. Compare bytes and metadata on retries. Reject conflicting rows or paths and preserve existing files.
4. On launch, verify referenced files by length and SHA-256. A matching partial can be flushed and published if the final file is absent. Mark missing and corrupt entries explicitly. Record unreferenced managed paths in the orphan inventory and preserve their contents. When a corrupt final and a matching partial coexist, preserve both for later inspection.
5. Leave pre-journal Task 2.9 directories intact. Their files lack a trusted meeting, participant and origin mapping. Capture starts idle on every launch. Task 2.11 marks unclosed journal sessions Interrupted after checking files and keeps their saved audio. [ADR 024](024-recording-lifecycle.md)

An origin change creates a separate scope. The API currently supplies no deployment identifier for distinguishing two backends successively served at the same origin. The v2 migration adds Pause and Resume edges, elapsed checkpoints and Interrupted status. Upload workers remain future work. [Database design](../architecture/DATABASE_DESIGN.md#local-sqlite-journal) and [acceptance procedure](../TEST_STRATEGY.md#recording-persistence-manual-check)
