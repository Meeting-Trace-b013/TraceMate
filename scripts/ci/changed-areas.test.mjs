import { describe, expect, it } from 'vitest';
import { classifyChanges, linuxOnly, toOutputs } from './changed-areas.mjs';

const selected = (paths) => {
  const {
    database,
    deployment,
    platforms,
    worker,
    workerPlatforms,
    full,
    docsOnly,
  } = classifyChanges(paths);
  return {
    database,
    deployment,
    platforms,
    worker,
    workerPlatforms,
    full,
    docsOnly,
  };
};

const none = {
  database: false,
  deployment: false,
  platforms: false,
  worker: false,
  workerPlatforms: false,
  full: false,
};

describe('classifyChanges', () => {
  it('keeps documentation-only changes on Linux verification', () => {
    expect(
      selected([
        'docs/requirements/SRS.md',
        'README.md',
        'AGENTS.md',
        'apps/desktop/README.md',
        'services/speech-worker/LABELLING.md',
        'docs/requirements/TraceMate-Features-2026-11-30.pdf',
      ]),
    ).toEqual({ ...none, docsOnly: true });
  });

  it('runs Windows and macOS for desktop changes', () => {
    expect(selected(['apps/desktop/src/main/permissions.ts'])).toEqual({
      ...none,
      platforms: true,
      docsOnly: false,
    });
  });

  it('checks the browser extension on Linux only', () => {
    for (const path of [
      'apps/browser-extension/src/meet/labels.ts',
      'apps/browser-extension/manifest.json',
      'apps/browser-extension/tests/fixtures/meet-call-en-muted.html',
    ]) {
      expect(selected([path]), path).toEqual({ ...none, docsOnly: false });
    }
  });

  it('runs PostgreSQL and deployment for API runtime, migrations and infrastructure changes', () => {
    for (const path of [
      'apps/api/src/modules/meetings/store.ts',
      'apps/api/drizzle/0004_example.sql',
      'infra/docker-compose.yml',
      'apps/api/Dockerfile',
    ]) {
      expect(selected([path]), path).toEqual({
        ...none,
        database: true,
        deployment: true,
        docsOnly: false,
      });
    }
  });

  it('selects deployment scripts and build context without unrelated jobs', () => {
    for (const path of ['scripts/deploy/smoke.mjs', '.dockerignore']) {
      expect(selected([path]), path).toEqual({
        ...none,
        deployment: true,
        docsOnly: false,
      });
    }
  });

  it('runs PostgreSQL without a Docker deployment for database test-only changes', () => {
    for (const path of [
      'apps/api/tests/projects.integration.ts',
      'vitest.database.config.ts',
      '.env.example',
    ]) {
      expect(selected([path]), path).toEqual({
        ...none,
        database: true,
        docsOnly: false,
      });
    }
  });

  it('runs every platform for the platform-specific signing-key code', () => {
    expect(selected(['apps/api/src/modules/auth/signing-key.ts'])).toEqual({
      ...none,
      database: true,
      deployment: true,
      platforms: true,
      docsOnly: false,
    });
  });

  it('runs PostgreSQL and platforms for shared packages and the toolchain', () => {
    for (const path of [
      'packages/contracts/src/system.ts',
      'packages/shared/src/index.ts',
      'package.json',
      'package-lock.json',
      '.nvmrc',
      'tsconfig.base.json',
    ]) {
      expect(selected([path]), path).toEqual({
        ...none,
        database: true,
        deployment: true,
        platforms: true,
        docsOnly: false,
      });
    }
  });

  it('runs the Linux speech worker jobs for worker changes', () => {
    expect(
      selected(['services/speech-worker/src/tracemate_speech/vad.py']),
    ).toEqual({ ...none, worker: true, docsOnly: false });
    expect(selected(['services/extraction-worker/pyproject.toml'])).toEqual({
      ...none,
      worker: true,
      docsOnly: false,
    });
  });

  it('keeps lint, formatting and checklist changes on Linux', () => {
    expect(
      selected([
        'eslint.config.mjs',
        '.prettierrc.json',
        '.prettierignore',
        'scripts/checklist/sync.mjs',
      ]),
    ).toEqual({ ...none, docsOnly: false });
  });

  it('combines areas across files', () => {
    expect(
      selected([
        'docs/TEST_STRATEGY.md',
        'apps/api/src/server.ts',
        'apps/desktop/src/preload/index.ts',
        'services/speech-worker/tests/test_stage.py',
      ]),
    ).toEqual({
      ...none,
      database: true,
      deployment: true,
      platforms: true,
      worker: true,
      docsOnly: false,
    });
  });

  it('runs everything when CI definitions change', () => {
    for (const path of [
      '.github/workflows/ci.yml',
      'scripts/ci/changed-areas.mjs',
    ]) {
      expect(selected(['docs/README.md', path]), path).toEqual({
        database: true,
        deployment: true,
        platforms: true,
        worker: true,
        workerPlatforms: true,
        full: true,
        docsOnly: false,
      });
    }
  });

  it('fails safe: an unrecognised path or an empty list runs everything', () => {
    expect(selected(['apps/mobile/src/index.ts']).full).toBe(true);
    expect(selected(['vitest.config.ts']).full).toBe(true);
    expect(selected(['.gitattributes']).platforms).toBe(true);
    expect(selected([]).full).toBe(true);
    expect(selected(['', '   ']).full).toBe(true);
  });

  it('normalises Windows separators and blank lines', () => {
    expect(selected(['apps\\desktop\\src\\bridge.ts', '']).platforms).toBe(
      true,
    );
  });

  it('explains why each area was selected', () => {
    expect(
      classifyChanges(['apps/api/src/server.ts', 'apps/api/src/config.ts'])
        .reasons,
    ).toEqual([
      'database: apps/api/src/server.ts',
      'deployment: apps/api/src/server.ts',
    ]);
  });
});

describe('toOutputs', () => {
  it('writes GitHub step outputs with the names the workflow reads', () => {
    expect(toOutputs(classifyChanges(['apps/desktop/src/bridge.ts']))).toEqual([
      'full=false',
      'database=false',
      'deployment=false',
      'platforms=true',
      'worker=false',
      'worker_platforms=false',
      'docs_only=false',
    ]);
  });
});

describe('linuxOnly', () => {
  it('drops Windows and macOS for post-merge pushes but keeps Linux jobs', () => {
    const selection = linuxOnly(classifyChanges(['.github/workflows/ci.yml']));
    expect(selection).toMatchObject({
      database: true,
      deployment: true,
      worker: true,
      platforms: false,
      workerPlatforms: false,
    });
    expect(selection.reasons.at(-1)).toContain('post-merge push');
  });

  it('leaves a Linux-only selection unchanged', () => {
    const selection = classifyChanges(['apps/api/src/server.ts']);
    expect(linuxOnly(selection)).toBe(selection);
  });
});
