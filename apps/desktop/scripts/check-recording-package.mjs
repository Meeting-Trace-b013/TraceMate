import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { log } from 'node:console';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
import { createPackageWithOptions } from '@electron/asar';
import electron from 'electron';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const tmp = await mkdtemp(join(tmpdir(), 'tracemate-asar-'));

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
  await createPackageWithOptions(source, join(resources, 'app.asar'), {
    unpack: '**/{tracemate-macos-mute,tracemate-windows-mute.exe}',
  });

  if (isMac) {
    const helper = join(
      resources,
      'app.asar.unpacked',
      'out',
      'main',
      'tracemate-macos-mute',
    );
    const replies = execFileSync(helper, {
      input: 'rr',
      encoding: 'utf8',
      timeout: 5_000,
    });
    assert.match(
      replies,
      /^(?:(?:muted|unmuted|unsupported|read-failed|device-changed|device-unavailable)\n){2}$/u,
    );
    log('Packaged macOS helper returned two Core Audio readings.');
  }

  if (process.platform === 'win32') {
    const helper = join(
      resources,
      'app.asar.unpacked',
      'out',
      'main',
      'tracemate-windows-mute.exe',
    );
    // A runner may have no capture endpoint. Assert the protocol, not a state.
    for (const role of ['console', 'communications']) {
      const replies = execFileSync(helper, [role], {
        input: 'rr',
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
      });
      assert.match(
        replies,
        /^(?:(?:muted|unmuted|volume-zero|unsupported|read-failed|device-changed|device-unavailable)\n){2}$/u,
      );
    }
    log('Packaged Windows helper returned two Core Audio readings per role.');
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
        if (version === 3) {
          assert.equal(
            db.prepare('SELECT count(*) AS count FROM recording_events').get()
              ?.count,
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
    assert.equal(version, 3, 'Packaged Electron did not migrate the journal.');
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
