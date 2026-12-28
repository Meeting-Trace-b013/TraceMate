import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
import { extractFile, listPackage, statFile } from '@electron/asar';
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';

/* global console */

// Checks the packaged beta apps that `npm run beta:make` left behind: what
// they contain, how they are locked down, that every native helper answers
// and that the app starts and opens its journal (ADR 045).

const release = fileURLToPath(
  new URL('../beta-build/release/', import.meta.url),
);
const mac = process.platform === 'darwin';
const journalVersion = 13;
const { betaVersion } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
const helpers = mac
  ? ['tracemate-macos-mute', 'tracemate-macos-zoom-mute']
  : ['tracemate-windows-mute.exe', 'tracemate-windows-zoom-mute.exe'];
// The product's own names of secrets, provider keys and private key files.
const secrets =
  /GROQ_API_KEY|gsk_[A-Za-z0-9]{20}|sk-[A-Za-z0-9_-]{20}|JWT_SECRET|WORKER_API_TOKEN|DATABASE_URL|POSTGRES_PASSWORD|postgresql:\/\/|BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[A-Za-z0-9]{20}|github_pat_|AGE-SECRET-KEY/u;

function checkContents(resources, entry) {
  const archive = join(resources, 'app.asar');
  // The archive names its files with this system's own separator.
  const files = listPackage(archive).map((path) => path.slice(1));
  for (const path of files) {
    assert.match(path, /^(?:package\.json|out(?:[\\/].*)?)$/u);
    if (!/\.(?:js|json|html|css)$/u.test(path)) continue;
    const content = extractFile(archive, path).toString('utf8');
    assert.doesNotMatch(content, secrets, `${path} must hold no secret.`);
    assert.doesNotMatch(content, /sourceMappingURL/u);
  }
  const main = extractFile(archive, join('out', 'main', 'index.js'));
  const servers =
    main.toString('utf8').match(/https:\/\/[a-z0-9.-]+\.ts\.net:\d+/gu) ?? [];
  assert.equal(new Set(servers).size, 1, 'One team server must be built in.');
  for (const helper of helpers)
    assert.equal(statFile(archive, join('out', 'main', helper)).unpacked, true);
  console.log(`${entry}: ${files.length} entries, no secrets, one server.`);
}

async function checkFuses(executable) {
  const wire = await getCurrentFuseWire(executable);
  for (const [fuse, state] of [
    [FuseV1Options.RunAsNode, FuseState.DISABLE],
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseState.DISABLE],
    [FuseV1Options.EnableNodeCliInspectArguments, FuseState.DISABLE],
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseState.ENABLE],
    [FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE],
  ])
    assert.equal(wire[fuse], state, `Fuse ${FuseV1Options[fuse]}`);
}

function checkMac(app, resources) {
  execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
  const plist = JSON.parse(
    execFileSync('plutil', [
      '-convert',
      'json',
      '-o',
      '-',
      join(app, 'Contents/Info.plist'),
    ]).toString(),
  );
  assert.equal(plist.CFBundleIdentifier, 'org.tracemate.desktop.beta');
  assert.match(plist.NSMicrophoneUsageDescription, /TraceMate/u);
  assert.equal(plist.CFBundleShortVersionString, betaVersion);
  for (const helper of helpers)
    assert.deepEqual(
      execFileSync('lipo', [
        '-archs',
        join(resources, 'app.asar.unpacked/out/main', helper),
      ])
        .toString()
        .trim()
        .split(' ')
        .sort(),
      ['arm64', 'x86_64'],
    );
}

function checkHelpers(resources) {
  for (const helper of helpers) {
    // Each request gets one fixed code, whatever this computer has.
    const { status, stdout, stderr } = spawnSync(
      join(resources, 'app.asar.unpacked/out/main', helper),
      helper === 'tracemate-windows-mute.exe' ? ['console'] : [],
      { input: 'rr', encoding: 'utf8', timeout: 15_000, windowsHide: true },
    );
    assert.equal(status, 0, `${helper} must end cleanly.`);
    assert.equal(stderr, '');
    assert.match(stdout, /^(?:[a-z-]+\r?\n){2}$/u);
    console.log(`${helper}: ${stdout.trim().split(/\s+/u).join(', ')}`);
  }
}

async function checkStart(executable) {
  const profile = mkdtempSync(join(tmpdir(), 'tracemate-beta-check-'));
  const env = {
    ...process.env,
    // A beta build must ignore this.
    TRACEMATE_API_URL: 'http://127.0.0.1:1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(
    executable,
    // The mock keeps this check out of the login keychain, where a rebuilt
    // app without a certificate would wait for the person's password.
    [`--user-data-dir=${profile}`, '--use-mock-keychain'],
    { env, stdio: 'ignore', windowsHide: true },
  );
  const exited = once(child, 'exit');
  void exited.catch(() => undefined);
  try {
    const journal = join(profile, 'recordings/v1/journal.sqlite');
    const deadline = Date.now() + 40_000;
    let version;
    while (version !== journalVersion && Date.now() < deadline) {
      assert.equal(child.exitCode, null, 'The app must keep running.');
      await delay(200);
      if (!existsSync(journal)) continue;
      try {
        using db = new DatabaseSync(journal, { readOnly: true });
        version = db.prepare('PRAGMA user_version').get()?.user_version;
      } catch (error) {
        // Still being created or migrated.
        if (error.errcode !== 14 && error.errcode !== 5) throw error;
      }
    }
    assert.equal(version, journalVersion);
    console.log('The app started and opened its journal.');
  } finally {
    child.kill('SIGKILL');
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

const packages = readdirSync(release).filter((name) =>
  name.startsWith(`TraceMate Beta-${process.platform}-`),
);
assert.ok(packages.length > 0, 'Run npm run beta:make first.');
for (const entry of packages) {
  const app = mac
    ? join(release, entry, 'TraceMate Beta.app')
    : join(release, entry);
  const resources = join(app, mac ? 'Contents/Resources' : 'resources');
  const executable = join(
    app,
    mac ? 'Contents/MacOS/TraceMateBeta' : 'TraceMateBeta.exe',
  );
  checkContents(resources, entry);
  await checkFuses(mac ? app : executable);
  if (mac) checkMac(app, resources);
  // The Intel app runs on Apple silicon only where Rosetta is installed.
  if (!entry.endsWith(process.arch)) continue;
  checkHelpers(resources);
  await checkStart(executable);
}
