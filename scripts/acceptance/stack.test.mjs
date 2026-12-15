import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { createStack, withBackupStack } from './stack.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

beforeEach(() => {
  vi.mocked(execFileSync).mockReset();
  vi.mocked(execFileSync).mockImplementation((_command, args, options) => {
    if (args.includes('port')) {
      return `127.0.0.1:${options.env.TRACEMATE_ACCEPTANCE_PORT}\n`;
    }
  });
});

function composeCalls() {
  return vi.mocked(execFileSync).mock.calls.map(([command, args, options]) => {
    expect(command).toBe('docker');
    expect(args[0]).toBe('compose');
    return {
      project: args[args.indexOf('-p') + 1],
      directory: dirname(args[args.indexOf('--env-file') + 1]),
      action: args.slice(args.indexOf('--profile') + 2),
      env: options.env,
    };
  });
}

it('gives the backup smoke its own Compose project and removes only that stack', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'tracemate-acceptance-test-'));
  try {
    const main = createStack(directory, 'acceptance');
    main.startApi();
    const smoke = vi.fn(async (origin, project) => {
      const [deployment, backup] = composeCalls();
      expect(origin).toBe(
        `http://127.0.0.1:${backup.env.TRACEMATE_ACCEPTANCE_PORT}`,
      );
      expect(Number(backup.env.TRACEMATE_ACCEPTANCE_PORT)).toBeGreaterThan(0);
      expect(project).toMatch(/^tracemate-backup-test-[a-f0-9]{12}$/);
      expect(project).toBe(backup.project);
      expect(project).not.toBe(deployment.project);
      expect(backup.directory).not.toBe(deployment.directory);
      expect(backup.env.POSTGRES_PASSWORD).not.toBe(
        deployment.env.POSTGRES_PASSWORD,
      );
    });

    await withBackupStack(smoke);

    expect(smoke).toHaveBeenCalledOnce();
    const [deployment, backup, binding, cleanup] = composeCalls();
    expect(deployment.project).toBe(main.project);
    expect(backup.action[0]).toBe('up');
    expect(binding.action).toEqual(['port', 'api', '3000']);
    expect(cleanup.project).toBe(backup.project);
    expect(cleanup.action).toEqual(['down', '--volumes']);
    expect(existsSync(backup.directory)).toBe(false);
    expect(existsSync(directory)).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each(['startup', 'smoke'])(
  'cleans up the backup stack after %s failure',
  async (stage) => {
    const failure = new Error(`${stage} failed`);
    if (stage === 'startup') {
      vi.mocked(execFileSync).mockImplementationOnce(() => {
        throw failure;
      });
    }
    const smoke = vi.fn().mockRejectedValue(failure);

    await expect(withBackupStack(smoke)).rejects.toBe(failure);

    expect(smoke).toHaveBeenCalledTimes(stage === 'startup' ? 0 : 1);
    const calls = composeCalls();
    expect(calls.at(-1)).toMatchObject({
      project: calls[0].project,
      action: ['down', '--volumes'],
    });
    expect(existsSync(calls[0].directory)).toBe(false);
  },
);
