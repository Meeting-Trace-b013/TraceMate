import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { log } from 'node:console';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
import { createPackageWithOptions, statFile } from '@electron/asar';
import electron from 'electron';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const tmp = await mkdtemp(join(tmpdir(), 'tracemate package & smoke-'));

try {
  const source = join(tmp, 'app');
  await cp(join(desktop, 'out'), join(source, 'out'), { recursive: true });
  await writeFile(
    join(source, 'package.json'),
    JSON.stringify({
      name: 'tracemate-persistence-check',
      main: 'out/main/index.js',
    }),
  );

  // Use a real Electron runtime and its standard resources/app.asar entry point.
  const isMac = process.platform === 'darwin';
  const distribution = isMac
    ? join(dirname(electron), '../..')
    : dirname(electron);
  const bundle = join(tmp, isMac ? 'Electron.app' : 'electron');
  await cp(distribution, bundle, { recursive: true, verbatimSymlinks: true });
  const resources = join(bundle, isMac ? 'Contents/Resources' : 'resources');
  const archive = join(resources, 'app.asar');
  await createPackageWithOptions(source, archive, {
    unpack: '**/{tracemate-macos-mute,tracemate-windows-mute.exe}',
  });

  if (isMac || process.platform === 'win32') {
    const binary = isMac
      ? 'tracemate-macos-mute'
      : 'tracemate-windows-mute.exe';
    const entry = join('out', 'main', binary);
    assert.equal(statFile(archive, entry).unpacked, true);
    const helper = join(resources, 'app.asar.unpacked', entry);
    const replyLine =
      /^(?:muted|unmuted|volume-zero|unsupported|read-failed|device-changed|device-unavailable)\n$/u;
    for (const args of isMac ? [[]] : [['console'], ['communications']]) {
      // A runner may have no capture endpoint. Every request still has one reply.
      const options = {
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 1_024,
      };
      const valid = spawnSync(helper, args, { ...options, input: 'rr' });
      assert.ifError(valid.error);
      assert.equal(valid.status, 0);
      assert.equal(valid.stderr, '');
      const lines = valid.stdout.match(/[^\n]*\n/gu) ?? [];
      assert.equal(lines.length, 2);
      assert.equal(lines.join(''), valid.stdout);
      for (const line of lines) assert.match(line, replyLine);

      const invalid = spawnSync(helper, args, { ...options, input: 'rxr' });
      assert.ifError(invalid.error);
      assert.equal(invalid.status, 1);
      assert.equal(invalid.stderr, '');
      assert.match(invalid.stdout, replyLine);
    }
    log(
      `Packaged ${process.platform} helper verified request, invalid byte and EOF handling.`,
    );
  }

  const profile = join(tmp, 'profile');
  const environment = {
    ...process.env,
    TRACEMATE_API_URL: 'http://127.0.0.1:1',
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  const child = spawn(
    join(bundle, isMac ? 'Contents/MacOS/Electron' : 'electron.exe'),
    [`--user-data-dir=${profile}`],
    { env: environment, stdio: 'ignore', windowsHide: true },
  );
  const exited = once(child, 'exit');
  // Handle spawn failures even if they arrive while polling the database.
  void exited.catch(() => undefined);
  try {
    const deadline = Date.now() + 20_000;
    const journal = join(profile, 'recordings', 'v1', 'journal.sqlite');
    let version;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `Packaged Electron exited with code ${child.exitCode}.`,
        );
      }
      try {
        using db = new DatabaseSync(journal, { readOnly: true });
        version = db.prepare('PRAGMA user_version').get()?.user_version;
        if (version === 12) {
          assert.equal(
            db.prepare('SELECT count(*) AS count FROM recording_events').get()
              ?.count,
            0,
          );
          assert.equal(
            db.prepare('SELECT count(*) AS count FROM held_chunks').get()
              ?.count,
            0,
          );
          assert.equal(
            db
              .prepare(
                'SELECT count(*) AS count FROM recording_original_starts',
              )
              .get()?.count,
            0,
          );
          assert.equal(
            db
              .prepare(
                "SELECT count(*) AS count FROM recording_sessions WHERE status = 'interrupted'",
              )
              .get()?.count,
            0,
          );
          assert.equal(
            db.prepare('SELECT count(*) AS count FROM recording_chunks').get()
              ?.count,
            0,
          );
          assert.equal(
            db
              .prepare('SELECT count(*) AS count FROM recording_overrides')
              .get()?.count,
            0,
          );
          for (const table of [
            'upload_grants',
            'upload_holds',
            'upload_sessions',
            'upload_chunks',
            'upload_manifests',
            'recording_clock_samples',
            'consent_withdrawals',
            'local_removals',
          ]) {
            assert.equal(
              db.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count,
              0,
              `${table} must exist and start empty.`,
            );
          }
          assert.equal(
            db.prepare('PRAGMA integrity_check').get()?.integrity_check,
            'ok',
          );
          break;
        }
      } catch (error) {
        if (error.errcode !== 14 && error.errcode !== 5) throw error;
      }
      await delay(100);
    }
    assert.equal(version, 12, 'Packaged Electron did not migrate the journal.');
    log(
      `ASAR package initialized the SQLite journal on ${process.platform} ${process.arch}.`,
    );
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
} finally {
  await rm(tmp, { recursive: true, force: true, maxRetries: 5 });
}
