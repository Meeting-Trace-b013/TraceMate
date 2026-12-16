/* global console */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { arch, platform, release, tmpdir, version as osVersion } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { seed, verify } from '../deploy/smoke.mjs';
import { countLeaks } from '../deploy/deploy.mjs';
import { createStack, repo, requireHealth, withBackupStack } from './stack.mjs';

const { values } = parseArgs({
  options: {
    output: { type: 'string' },
    python: { type: 'string' },
    local: { type: 'boolean' },
  },
});
const directory = values.output
  ? resolve(values.output)
  : mkdtempSync(join(tmpdir(), 'tracemate-acceptance-report-'));
if (values.output) mkdirSync(directory, { mode: 0o700 });
const windows = platform() === 'win32';
const python = values.python ?? (windows ? 'py' : 'python3.12');
const pythonArgs = windows && !values.python ? ['-3.12'] : [];
const npm = windows
  ? [
      process.execPath,
      join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    ]
  : ['npm'];

/**
 * The API's audio volume is POSIX only (ADR 018), so suites that need it skip
 * on Windows (apps/api/tests/platform.ts). On a Windows machine the runner
 * still runs them, in Linux, as CI does (FIX-09). A suite is found by its
 * import of that flag, so a new one cannot be missed.
 */
function posixAudioSuites() {
  const tests = join(repo, 'apps/api/tests');
  return readdirSync(tests)
    .filter((name) => name.endsWith('.integration.ts'))
    .filter((name) =>
      readFileSync(join(tests, name), 'utf8').includes("from './platform.js'"),
    )
    .sort()
    .map((name) => `apps/api/tests/${name}`);
}

// Copies the checkout without host dependencies, installs FFmpeg and FLAC as
// the CI job does and runs the named database suites. TEST_DATABASE_URL comes
// from the environment, so the disposable password is never in the report.
const linuxAudioSuiteScript = [
  'set -eu',
  'apt-get update -qq >/dev/null',
  'apt-get install -y -qq --no-install-recommends ffmpeg flac >/dev/null',
  'mkdir /work',
  "tar -C /src --exclude=./node_modules --exclude='*/node_modules' --exclude=./.git -cf - . | tar -C /work -xf -",
  'cd /work',
  'npm ci --no-audit --no-fund --loglevel=error',
  'npm run test:db -- "$@"',
].join('\n');

const report = {
  startedAt: new Date().toISOString(),
  revision: execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repo,
    encoding: 'utf8',
  }).trim(),
  dirty:
    execFileSync('git', ['status', '--porcelain'], {
      cwd: repo,
      encoding: 'utf8',
    }).length > 0,
  os: {
    platform: platform(),
    release: release(),
    version: osVersion(),
    arch: arch(),
    node: process.version,
  },
  checks: [],
};
if (platform() === 'darwin') {
  report.os.product = execFileSync('sw_vers', [], { encoding: 'utf8' }).trim();
}
if (windows) {
  report.os.product = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber | ConvertTo-Json -Compress',
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 20_000 },
  ).trim();
}

function save() {
  writeFileSync(
    join(directory, 'report.json'),
    JSON.stringify(report, null, 2),
    { mode: 0o600 },
  );
}

function record(check) {
  report.checks.push(check);
  save();
  console.log(
    `${check.status} ${check.name}${check.reason ? ` (${check.reason})` : ''}`,
  );
  return check.status === 'pass';
}

function skipped(name, reason) {
  return record({ name, status: 'skipped', reason });
}

function run(
  name,
  command,
  { cwd = repo, env = {}, timeout = 600_000, outputPattern } = {},
) {
  const start = Date.now();
  const [exe, ...args] = command;
  const result = spawnSync(exe, args, {
    cwd,
    env: { ...process.env, ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
    timeout,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  const log = `${String(report.checks.length + 1).padStart(2, '0')}.log`;
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  const validOutput = !outputPattern || outputPattern.test(output);
  writeFileSync(join(directory, log), output, { mode: 0o600 });
  const testCounts = output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) =>
      /^(Test Files|Tests)\s+\d|^\d+ (?:passed|skipped|failed).+ in /u.test(
        line,
      ),
    );
  return record({
    name,
    command,
    exitCode: result.status,
    signal: result.signal,
    status:
      result.status === 0 && !result.error && validOutput ? 'pass' : 'fail',
    reason:
      result.error?.code ??
      (validOutput ? undefined : 'Unexpected version output.'),
    elapsedMs: Date.now() - start,
    log,
    ...(testCounts.length && { testCounts }),
  });
}

async function check(name, work) {
  const start = Date.now();
  try {
    await work();
    return record({
      name,
      status: 'pass',
      exitCode: 0,
      elapsedMs: Date.now() - start,
    });
  } catch (error) {
    return record({
      name,
      status: 'fail',
      exitCode: typeof error.status === 'number' ? error.status : 1,
      elapsedMs: Date.now() - start,
      reason: error.code ?? 'See command output for the failing assertion.',
    });
  }
}

console.log(`TraceMate acceptance report directory: ${directory}`);
save();
const supported = ['darwin:arm64', 'win32:x64'].includes(
  `${platform()}:${arch()}`,
);
const nodeOk = await check('Platform and Node prerequisites', () => {
  if (!supported || process.versions.node.split('.')[0] !== '24') {
    throw Object.assign(new Error('Unsupported platform'), {
      code: 'Requires Node 24 and Apple Silicon macOS or Windows x64',
    });
  }
});
const npmOk = run('npm 11 prerequisite', [...npm, '--version'], {
  outputPattern: /^11\./u,
});
const ffmpegOk = run('FFmpeg prerequisite', ['ffmpeg', '-version']);
const ffprobeOk = run('ffprobe prerequisite', ['ffprobe', '-version']);
const pythonOk = run('Python prerequisite', [
  python,
  ...pythonArgs,
  '-c',
  'import sys; print(sys.version); sys.exit(0 if sys.version_info[:2] == (3, 12) else 1)',
]);
const dockerOk = run('Docker daemon prerequisite', [
  'docker',
  'info',
  '--format',
  '{{.ServerVersion}}',
]);
const composeOk = run('Docker Compose prerequisite', [
  'docker',
  'compose',
  'version',
]);
const ageOk = windows
  ? skipped(
      'Encrypted backup smoke prerequisite',
      'Existing backup driver requires POSIX permissions on the host.',
    )
  : run('age prerequisite', ['age', '--version']);
const nativeOk = windows
  ? run('Windows .NET Framework C# compiler', [
      join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'Microsoft.NET',
        'Framework64',
        'v4.0.30319',
        'csc.exe',
      ),
      '-help',
    ])
  : run('macOS clang prerequisite', ['xcrun', '--find', 'clang']);

const installed =
  nodeOk && npmOk && run('Install locked dependencies', [...npm, 'ci']);
let built = false;
if (installed) {
  for (const [name, script] of [
    ['Lint', 'lint'],
    ['Formatting', 'format:check'],
    ['Type checking', 'typecheck'],
    ['Unit tests', 'test'],
  ])
    run(name, [...npm, 'run', script]);
  built =
    nativeOk &&
    run('Build API, Electron and browser extension', [...npm, 'run', 'build']);
  if (!nativeOk)
    skipped(
      'Build API, Electron and browser extension',
      'Native compiler unavailable.',
    );
  if (built)
    run('Packaged Electron and native helper smoke', [
      ...npm,
      'run',
      'test:package',
      '-w',
      '@tracemate/desktop',
    ]);
  else
    skipped(
      'Packaged Electron and native helper smoke',
      'A successful build is required.',
    );
} else {
  skipped(
    'JavaScript verification',
    'Node/npm prerequisites or dependency installation failed.',
  );
}
if (!ffmpegOk || !ffprobeOk)
  skipped(
    'Independent local FLAC decoding',
    'Install FFmpeg and ffprobe and rerun.',
  );

if (dockerOk && composeOk) {
  const stackDir = join(directory, 'docker');
  mkdirSync(stackDir, { mode: 0o700 });
  const stack = createStack(stackDir, 'acceptance');
  async function smokeAfterRestart(smokeFile) {
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const container = stack.compose(['ps', '-q', 'api'], 'pipe');
        const health = execFileSync(
          'docker',
          ['inspect', '-f', '{{.State.Health.Status}}', container],
          { encoding: 'utf8' },
        ).trim();
        if (health !== 'healthy')
          throw new Error('Waiting for container health.');
        const origin = stack.apiOrigin();
        await requireHealth(origin);
        await verify(origin, smokeFile);
        return;
      } catch (error) {
        if (attempt === 29) throw error;
        await delay(1_000);
      }
    }
  }
  try {
    const started = await check(
      'Start disposable PostgreSQL and Redis',
      stack.startDatabase,
    );
    if (started && installed && ffmpegOk) {
      run('PostgreSQL integration tests', [...npm, 'run', 'test:db'], {
        env: { TEST_DATABASE_URL: stack.databaseUrl() },
        // The whole suite takes 8.5 to 9.5 minutes on a Windows laptop, close
        // to the 10-minute default, and grows with each feature.
        timeout: 1_500_000,
      });
    } else {
      skipped(
        'PostgreSQL integration tests',
        'PostgreSQL, npm dependencies and FFmpeg are required.',
      );
    }
    if (windows) {
      const suites = posixAudioSuites();
      if (started && suites.length) {
        run(
          'PostgreSQL audio-volume integration tests (Linux container)',
          [
            'docker',
            'run',
            '--rm',
            '--network',
            stack.network,
            '-e',
            'TEST_DATABASE_URL',
            // Plain output, so the report can read the test counts.
            '-e',
            'NO_COLOR',
            '-e',
            'FORCE_COLOR',
            '-v',
            `${repo.replace(/[\\/]+$/u, '')}:/src:ro`,
            'node:24-bookworm',
            'bash',
            '-c',
            linuxAudioSuiteScript,
            'bash',
            ...suites,
          ],
          {
            env: { TEST_DATABASE_URL: stack.networkDatabaseUrl() },
            timeout: 1_500_000,
          },
        );
      } else {
        skipped(
          'PostgreSQL audio-volume integration tests (Linux container)',
          'The disposable PostgreSQL did not start.',
        );
      }
    }
    const deployed = await check(
      'Build and start disposable API container',
      stack.startApi,
    );
    if (deployed) {
      const origin = stack.apiOrigin();
      const state = join(stackDir, 'smoke-private.json');
      const seeded = await check(
        'API health, accounts and project authorization smoke',
        () => seed(origin, state),
      );
      if (built && ffmpegOk && ffprobeOk) {
        run(
          'Electron UI and independently decoded synthetic capture',
          [
            process.execPath,
            'scripts/acceptance/electron-smoke.mjs',
            origin,
            directory,
          ],
          { timeout: 150_000 },
        );
      } else {
        skipped(
          'Electron UI and independently decoded synthetic capture',
          'A desktop build, FFmpeg and ffprobe are required.',
        );
      }
      if (seeded) {
        await check('Disposable API logs omit fixture credentials', () => {
          const { owner, ownerToken } = JSON.parse(readFileSync(state, 'utf8'));
          const logs = stack.compose(['logs', '--no-color', 'api'], 'pipe');
          if (countLeaks(logs, [owner.password, ownerToken]) !== 0) {
            throw Object.assign(
              new Error('Fixture credentials found in logs'),
              { code: 'API log credential match' },
            );
          }
        });
        await check('API restart and stored session', async () => {
          stack.compose(['restart', 'api']);
          await smokeAfterRestart(state);
        });
        await check('Redis outage and API access', async () => {
          stack.compose(['stop', 'redis']);
          try {
            await requireHealth(stack.apiOrigin());
            await verify(stack.apiOrigin(), state);
          } finally {
            stack.compose(['start', 'redis']);
          }
        });
        await check('PostgreSQL outage and recovery', async () => {
          stack.compose(['stop', 'postgres']);
          try {
            await requireHealth(stack.apiOrigin());
          } finally {
            stack.compose([
              'up',
              '-d',
              '--wait',
              '--wait-timeout',
              '90',
              'postgres',
            ]);
            stack.compose(['restart', 'api']);
            await smokeAfterRestart(state);
          }
        });
      }
      await check('Graceful API stop', () => {
        const id = stack.compose(['ps', '-q', 'api'], 'pipe');
        stack.compose(['stop', 'api']);
        const exit = execFileSync(
          'docker',
          ['inspect', '-f', '{{.State.ExitCode}}', id],
          { encoding: 'utf8' },
        ).trim();
        if (exit !== '0')
          throw Object.assign(new Error('API did not stop gracefully'), {
            code: `API container exited ${exit}`,
          });
      });
      await check('Invalid database URL is rejected', () => {
        const result = spawnSync(
          'docker',
          [
            'run',
            '--rm',
            '--network',
            'none',
            '-e',
            'DATABASE_URL=not-a-url',
            'tracemate-api:acceptance',
          ],
          {
            encoding: 'utf8',
            timeout: 20_000,
            windowsHide: true,
          },
        );
        if (
          result.status !== 1 ||
          !/DATABASE_URL/u.test(result.stdout + result.stderr)
        ) {
          throw Object.assign(new Error('Unexpected invalid database result'), {
            code: 'Expected API startup to reject DATABASE_URL',
          });
        }
      });
    }
  } finally {
    await check('Clean up disposable Docker stack', stack.stop);
  }
  if (ageOk) {
    await check('Isolated backup Compose stack setup and cleanup', () =>
      withBackupStack((origin, project) =>
        run('Encrypted PostgreSQL and audio backup/restore smoke', [
          process.execPath,
          'scripts/deploy/backup-smoke.mjs',
          origin,
          project,
        ]),
      ),
    );
  }
} else {
  skipped(
    'Database and deployment verification',
    'A running Docker daemon and Docker Compose are required.',
  );
}

if (pythonOk) {
  for (const [worker, cli, fixtureArgs] of [
    [
      'speech-worker',
      'tm-speech-eval',
      ['--hypotheses', 'examples/synthetic/hypotheses'],
    ],
    [
      'extraction-worker',
      'tm-extract',
      ['--predictions', 'examples/synthetic/predictions'],
    ],
  ]) {
    const environment = join(directory, worker);
    const bin = join(environment, windows ? 'Scripts' : 'bin');
    const executable = (name) => join(bin, windows ? `${name}.exe` : name);
    const workerPython = executable('python');
    const opts = { cwd: join(repo, 'services', worker) };
    const created = run(`${worker}: create virtual environment`, [
      python,
      ...pythonArgs,
      '-m',
      'venv',
      environment,
    ]);
    if (
      !created ||
      !run(
        `${worker}: install test dependencies`,
        [workerPython, '-m', 'pip', 'install', '-e', '.[dev]'],
        opts,
      )
    ) {
      skipped(
        `${worker}: verification`,
        'Virtual environment or installation failed.',
      );
      continue;
    }
    run(`${worker}: Ruff lint`, [executable('ruff'), 'check', '.'], opts);
    run(
      `${worker}: Ruff formatting`,
      [executable('ruff'), 'format', '--check', '.'],
      opts,
    );
    run(`${worker}: pytest`, [workerPython, '-m', 'pytest'], opts);
    const manifest = 'examples/synthetic/manifest.json';
    if (worker === 'extraction-worker') {
      run(
        `${worker}: validate synthetic fixture`,
        [executable(cli), 'validate', manifest],
        opts,
      );
    }
    run(
      `${worker}: score synthetic fixture`,
      [executable(cli), 'score', manifest, ...fixtureArgs],
      opts,
    );
    if (worker === 'speech-worker') {
      if (
        run(
          'Speech: remove fast aligner',
          [workerPython, '-m', 'pip', 'uninstall', '-y', 'rapidfuzz'],
          opts,
        )
      ) {
        run('Speech: pure-Python pytest', [workerPython, '-m', 'pytest'], opts);
      }
      if (
        values.local &&
        run(
          'Speech: install local VAD extra',
          [workerPython, '-m', 'pip', 'install', '-e', '.[dev,local]'],
          opts,
        )
      ) {
        run(
          'Speech: pytest with Silero VAD',
          [workerPython, '-m', 'pytest'],
          opts,
        );
      }
      if (!values.local)
        skipped(
          'Speech: Silero VAD test variant',
          'Pass --local to install and test the optional CPU runtime.',
        );
    }
  }
} else {
  skipped(
    'Worker verification',
    'Install Python 3.12 or pass --python with its executable.',
  );
}
report.finishedAt = new Date().toISOString();
save();
process.exitCode = report.checks.some((result) => result.status === 'fail')
  ? 1
  : 0;
