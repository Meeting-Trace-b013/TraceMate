/* global AbortController, console, setTimeout, URL */

import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const audioMount = '/var/lib/tracemate/audio';
const restoreScript = fileURLToPath(
  new URL('./verify-restored-audio.sh', import.meta.url),
);
const files = ['postgres.dump.age', 'audio.tar.age'];
const digestPattern = /^[a-f0-9]{64}$/;
const sourceProject = /^tracemate-(?:server|backup-test-[a-z0-9-]+)$/;
const postgresImagePattern = /^postgres:17-alpine@sha256:[a-f0-9]{64}$/;
const bundlePattern =
  /^backup-(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2}\.\d{3}Z)-[0-9a-f]{8}$/;
const hour = 60 * 60 * 1000;
const dock = (...args) => ['docker', ...args];

function start(command, stdin, stdout) {
  const [file, ...args] = command;
  const child = spawn(file, args, { stdio: [stdin, stdout, 'ignore'] });
  const done = new Promise((resolve, reject) => {
    child.once('error', () => reject(new Error(`Could not run ${file}.`)));
    child.once('close', (code) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(`${file} ${args[0]} failed (exit ${code ?? 'signal'}).`),
        );
    });
  });
  return { child, done };
}

async function output(command) {
  const { child, done } = start(command, 'ignore', 'pipe');
  child.stdout.setEncoding('utf8');
  let result = '';
  child.stdout.on('data', (chunk) => {
    result += chunk;
  });
  await done;
  return result.trim();
}

async function transfer(source, target, signal) {
  // Tear down both subprocesses if either side fails. Docker stdout is data only.
  const reader = Array.isArray(source)
    ? start(source, 'ignore', 'pipe')
    : undefined;
  const writer = Array.isArray(target)
    ? start(target, 'pipe', 'ignore')
    : undefined;
  const jobs = [
    reader?.done,
    writer?.done,
    pipeline(reader?.child.stdout ?? source, writer?.child.stdin ?? target, {
      signal,
    }),
  ];
  try {
    await Promise.all(jobs);
  } catch (error) {
    reader?.child.kill();
    writer?.child.kill();
    await Promise.allSettled(jobs);
    throw error;
  }
}

async function encrypt(command, path, recipient, signal) {
  // The archive travels through pipes. Plaintext never lands on the host filesystem.
  const source = start(command, 'ignore', 'pipe');
  const destination = createWriteStream(path, { flags: 'wx', mode: 0o600 });
  const age = start(['age', '-r', recipient], 'pipe', 'pipe');
  const jobs = [
    source.done,
    age.done,
    pipeline(source.child.stdout, age.child.stdin, { signal }),
    pipeline(age.child.stdout, destination, { signal }),
  ];
  try {
    await Promise.all(jobs);
  } catch (error) {
    source.child.kill();
    age.child.kill();
    await Promise.allSettled(jobs);
    throw error;
  }
  const file = await open(path, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function privatePath(path, isDirectory) {
  const entry = await lstat(path);
  if (
    !(isDirectory ? entry.isDirectory() : entry.isFile()) ||
    (entry.mode & 0o077) !== 0 ||
    entry.uid !== process.getuid()
  ) {
    throw new Error(
      `Use a private, user-owned ${isDirectory ? 'directory (0700)' : 'file (0600)'}.`,
    );
  }
}

async function service(project, name) {
  const ids = await output(
    dock(
      'ps',
      '-q',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--filter',
      `label=com.docker.compose.service=${name}`,
    ),
  );
  if (!/^[0-9a-f]{12,64}$/.test(ids)) {
    throw new Error(`Expected one running ${name} container in ${project}.`);
  }
  return ids;
}

async function state(id, template) {
  return output(dock('inspect', '--format', template, id));
}

async function waitHealthy(id) {
  for (let attempt = 0; attempt < 45; attempt++) {
    if ((await state(id, '{{.State.Health.Status}}')) === 'healthy') return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(
    'The API did not become healthy after backup. Check deployment status.',
  );
}

async function backup(directory, recipient, project, signal) {
  if (
    !sourceProject.test(project) ||
    !/^age1[a-z0-9]{58,2000}$/.test(recipient ?? '')
  ) {
    throw new Error(
      'Set a native age recipient and use the staging Compose project.',
    );
  }
  if (!isAbsolute(directory))
    throw new Error('Use an absolute backup directory.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await privatePath(directory, true);
  await output(['age', '--version']);
  const root = await realpath(directory);
  const api = await service(project, 'api');
  const postgres = await service(project, 'postgres');
  const image = await state(postgres, '{{.Config.Image}}');
  const volume = await state(
    api,
    `{{range .Mounts}}{{if eq .Destination "${audioMount}"}}{{.Name}}{{end}}{{end}}`,
  );
  if (!postgresImagePattern.test(image) || volume !== `${project}_audio-data`) {
    throw new Error(
      'Expected the Task 2.6 PostgreSQL image and the matching named audio volume.',
    );
  }

  if ((await state(api, '{{.State.Health.Status}}')) !== 'healthy') {
    throw new Error('Back up the staging API after it becomes healthy.');
  }
  const capturedAt = new Date().toISOString();
  const bundle = join(
    root,
    `backup-${capturedAt.replaceAll(':', '-')}-${randomBytes(4).toString('hex')}`,
  );
  const lock = `${project}-backup`;
  const pending = await mkdtemp(join(root, '.pending-'));
  let locked = false;
  try {
    // Docker's unique container name serializes backups even across different destinations.
    await output(
      dock(
        'create',
        '--name',
        lock,
        '--network',
        'none',
        '--read-only',
        '--mount',
        `type=volume,source=${volume},target=/audio,readonly`,
        '--entrypoint',
        'tar',
        image,
        '-cf',
        '-',
        '-C',
        '/audio',
        '.',
      ),
    );
    locked = true;
    signal.throwIfAborted();
    try {
      await output(dock('stop', api));
      if (
        (await state(api, '{{.State.Status}} {{.State.ExitCode}}')) !==
        'exited 0'
      ) {
        throw new Error('The API did not stop cleanly. Backup discarded.');
      }
      const stopTime = await state(
        api,
        '{{.State.StartedAt}} {{.State.FinishedAt}}',
      );
      await encrypt(
        dock(
          'exec',
          postgres,
          'sh',
          '-ec',
          'exec pg_dump --format=custom --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
        ),
        join(pending, files[0]),
        recipient,
        signal,
      );
      await encrypt(
        dock('start', '-a', lock),
        join(pending, files[1]),
        recipient,
        signal,
      );
      if (
        (await state(api, '{{.State.StartedAt}} {{.State.FinishedAt}}')) !==
        stopTime
      ) {
        throw new Error(
          'The API changed state during capture. Backup discarded.',
        );
      }
    } finally {
      await output(dock('start', api));
      await waitHealthy(api);
    }
    signal.throwIfAborted();
    const checksums = await Promise.all(
      files.map((name) => sha256(join(pending, name))),
    );
    await writeFile(
      join(pending, 'manifest.json'),
      JSON.stringify({ format: 1, capturedAt, image, checksums }) + '\n',
      { mode: 0o600, flag: 'wx', flush: true },
    );
    await rename(pending, bundle);
    console.log(`Backup written to ${bundle}`);
  } finally {
    try {
      if (locked) await output(dock('rm', '-fv', lock));
    } finally {
      await rm(pending, { recursive: true, force: true });
    }
  }
}

/** The latest 02:30 local time at or before `now`. A backup older than this is due. */
export function lastBackupSlot(now) {
  const slot = new Date(now);
  slot.setHours(2, 30, 0, 0);
  if (slot > now) slot.setDate(slot.getDate() - 1);
  return slot;
}

/** The capture time of the newest published bundle, or undefined. */
export function newestBackup(names) {
  const times = names.flatMap((name) => {
    const match = bundlePattern.exec(name);
    return match ? [Date.parse(`${match[1]}:${match[2]}:${match[3]}`)] : [];
  });
  return times.length ? new Date(Math.max(...times)) : undefined;
}

/** Warn when no bundle is newer than 36 hours, at most about once a day. */
export function shouldWarn(now, newest, lastWarning) {
  return (
    (!newest || now - newest > 36 * hour) &&
    (!lastWarning || now - lastWarning > 20 * hour)
  );
}

async function recordingActive(project) {
  // A meeting nobody ended keeps its recording window open for days, so an open window
  // counts only while it is new. After that, recent audio shows that people are recording.
  const answer = await output(
    dock(
      'exec',
      await service(project, 'postgres'),
      'sh',
      '-ec',
      `exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "
        SELECT EXISTS (
          SELECT 1 FROM audio_chunks
          WHERE received_at > now() - interval '15 minutes'
        ) OR EXISTS (
          SELECT 1 FROM meeting_recording_windows
          WHERE stopped_at IS NULL
            AND started_at > now() - interval '15 minutes'
        )"`,
    ),
  );
  if (answer !== 't' && answer !== 'f')
    throw new Error('Could not check for a running recording.');
  return answer === 't';
}

async function warnIfOld(directory) {
  const marker = join(directory, '.last-warning');
  const newest = newestBackup(await readdir(directory));
  const lastWarning = await stat(marker).then(
    (entry) => entry.mtime,
    () => undefined,
  );
  const now = new Date();
  if (!shouldWarn(now, newest, lastWarning)) return;
  const message = newest
    ? `The last team server backup is ${Math.floor((now - newest) / hour)} hours old. Open Docker and leave it running.`
    : 'The team server has no backup. Open Docker and leave it running.';
  console.error(`${now.toISOString()} WARNING ${message}`);
  await writeFile(marker, '', { mode: 0o600 });
  // macOS only. Elsewhere the log line above is the warning.
  if (process.platform === 'darwin')
    await output([
      'osascript',
      '-e',
      `display notification "${message}" with title "TraceMate backup"`,
    ]).catch(() => undefined);
}

/** The hourly job: one backup per night, retried each hour until it succeeds. */
async function scheduled(directory, recipient, project, signal) {
  if (!isAbsolute(directory))
    throw new Error('Use an absolute backup directory.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await privatePath(directory, true);
  const newest = newestBackup(await readdir(directory));
  if (newest && newest >= lastBackupSlot(new Date())) return;
  try {
    await output(dock('info')).catch(() => {
      throw new Error('Docker is not running. Retrying in an hour.');
    });
    if (await recordingActive(project)) {
      console.log(
        `${new Date().toISOString()} Postponed for an hour: a recording is running.`,
      );
    } else {
      await backup(directory, recipient, project, signal);
    }
  } finally {
    await warnIfOld(directory);
  }
}

export function validateManifest(manifest) {
  if (
    manifest?.format !== 1 ||
    typeof manifest.image !== 'string' ||
    !postgresImagePattern.test(manifest.image) ||
    !Array.isArray(manifest.checksums) ||
    manifest.checksums.length !== files.length ||
    !manifest.checksums.every(
      (checksum) =>
        typeof checksum === 'string' && digestPattern.test(checksum),
    )
  ) {
    throw new Error('Unsupported backup manifest.');
  }
}

async function restore(bundle, identity, signal, keep) {
  if (
    !isAbsolute(bundle) ||
    !isAbsolute(identity) ||
    !basename(bundle).startsWith('backup-')
  ) {
    throw new Error(
      'Use absolute paths to a published backup directory and an age identity.',
    );
  }
  await privatePath(bundle, true);
  await privatePath(identity, false);
  const manifestPath = join(bundle, 'manifest.json');
  await privatePath(manifestPath, false);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  validateManifest(manifest);
  const paths = files.map((name) => join(bundle, name));
  for (const [index, path] of paths.entries()) {
    await privatePath(path, false);
    if ((await sha256(path)) !== manifest.checksums[index]) {
      throw new Error(`Backup checksum failed for ${files[index]}.`);
    }
  }

  // No deployment project, shared mounts, network, or published ports are used here.
  const name = `tracemate-restore-${randomUUID()}`;
  const volume = name + '-audio';
  const password = randomBytes(24).toString('hex');
  signal.throwIfAborted();
  await output(['age', '--version']);
  await output(dock('volume', 'create', volume));
  let created = false;
  let verified = false;
  try {
    await output(
      dock(
        'create',
        '--network',
        'none',
        '--name',
        name,
        '-e',
        `POSTGRES_PASSWORD=${password}`,
        '-e',
        'POSTGRES_DB=restored',
        '--mount',
        `type=volume,source=${volume},target=/audio`,
        manifest.image,
      ),
    );
    created = true;
    await output(dock('start', name));
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        await output(
          dock(
            'exec',
            name,
            'pg_isready',
            '-h',
            '127.0.0.1',
            '-U',
            'postgres',
            '-d',
            'restored',
          ),
        );
        break;
      } catch (error) {
        if (attempt === 29) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    await transfer(
      ['age', '-d', '-i', identity, paths[0]],
      dock(
        'exec',
        '-i',
        name,
        'pg_restore',
        '--single-transaction',
        '--exit-on-error',
        '--no-owner',
        '--no-privileges',
        '-U',
        'postgres',
        '-d',
        'restored',
      ),
      signal,
    );
    await transfer(
      ['age', '-d', '-i', identity, paths[1]],
      dock('exec', '-i', name, 'tar', '-xpf', '-', '-C', '/audio'),
      signal,
    );
    const { child, done } = start(
      dock('exec', '-i', name, 'sh', '-es'),
      'pipe',
      'inherit',
    );
    await Promise.all([
      done,
      pipeline(createReadStream(restoreScript), child.stdin, { signal }),
    ]);
    verified = true;
    if (keep)
      console.log(
        `Kept isolated PostgreSQL container ${name} and audio volume ${volume}.`,
      );
  } finally {
    if (!keep || !verified) {
      try {
        if (created) await output(dock('rm', '-fv', name));
      } finally {
        await output(dock('volume', 'rm', volume));
      }
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, path, identity, ...options] = process.argv.slice(2);
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  try {
    if (!process.getuid)
      throw new Error(
        'Run backup and restore on the Mac or Linux Docker host.',
      );
    if (
      (command === 'create' || command === 'scheduled') &&
      path &&
      !identity
    ) {
      await (command === 'create' ? backup : scheduled)(
        path,
        process.env.TRACEMATE_BACKUP_RECIPIENT,
        process.env.TRACEMATE_BACKUP_PROJECT ?? 'tracemate-server',
        controller.signal,
      );
    } else if (
      command === 'verify' &&
      path &&
      identity &&
      (options.length === 0 ||
        (options.length === 1 && options[0] === '--keep'))
    ) {
      await restore(path, identity, controller.signal, options[0] === '--keep');
    } else {
      throw new Error(
        'Usage: backup.mjs create|scheduled <backup-directory> | verify <bundle> <age-identity> [--keep]',
      );
    }
  } catch (error) {
    console.error(
      command === 'scheduled'
        ? `${new Date().toISOString()} ${error.message}`
        : error.message,
    );
    process.exitCode = 1;
  }
}
