import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { betaMenu } from '../src/main/beta-menu';
import {
  firstUpdateCheckMs,
  startBetaUpdates,
  updateCheckIntervalMs,
  updateFeed,
  type Updater,
} from '../src/main/beta-updates';
import { readBuildProfile } from '../src/main/build-profile';
import { createZoomAccessRequest } from '../src/main/mute/zoom-access';
import { handleSquirrelStart } from '../src/main/squirrel-startup';

const origin = 'https://team.example.ts.net:10000';
const beta = { beta: true, apiOrigin: origin, macSigned: true };

describe('build profile (ADR 045)', () => {
  it('is a beta only in the beta build mode', () => {
    const settings = {
      MAIN_VITE_BETA_API_ORIGIN: origin,
      MAIN_VITE_BETA_MAC_SIGNED: '1',
    };
    expect(readBuildProfile({ ...settings, MODE: 'beta' })).toEqual(beta);
    for (const MODE of ['production', 'development', 'test', undefined])
      expect(readBuildProfile({ ...settings, MODE })).toEqual({
        beta: false,
        apiOrigin: null,
        macSigned: false,
      });
  });

  it('reads a missing setting as unset', () => {
    expect(readBuildProfile({ MODE: 'beta' })).toEqual({
      beta: true,
      apiOrigin: null,
      macSigned: false,
    });
  });
});

describe('beta menu', () => {
  const roles = (items: MenuItemConstructorOptions[]): unknown[] =>
    items.flatMap(({ role, submenu }) => [
      role,
      ...(Array.isArray(submenu) ? roles(submenu) : []),
    ]);

  it.each(['darwin', 'win32'] as const)(
    'offers no reload or developer tools on %s',
    (platform) => {
      const found = roles(betaMenu(platform));
      expect(found).toContain('editMenu');
      for (const role of [
        'viewMenu',
        'reload',
        'forceReload',
        'toggleDevTools',
      ])
        expect(found).not.toContain(role);
      expect(found.includes('appMenu')).toBe(platform === 'darwin');
    },
  );
});

describe('beta updates', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reads updates only from the team server over HTTPS', () => {
    expect(updateFeed(beta, 'win32', 'x64')).toEqual({
      url: `${origin}/desktop-updates/win32/x64`,
    });
    expect(updateFeed(beta, 'darwin', 'arm64')).toEqual({
      url: `${origin}/desktop-updates/darwin/arm64/RELEASES.json`,
      serverType: 'json',
    });
  });

  it.each([
    ['another build', { ...beta, beta: false }, 'win32'],
    ['plain HTTP', { ...beta, apiOrigin: 'http://127.0.0.1:3000' }, 'win32'],
    ['no server', { ...beta, apiOrigin: null }, 'win32'],
    ['macOS without a certificate', { ...beta, macSigned: false }, 'darwin'],
    ['Linux', beta, 'linux'],
  ] as const)('has no feed with %s', (_title, profile, platform) => {
    expect(updateFeed(profile, platform, 'x64')).toBeNull();
  });

  function setup() {
    const listeners = new Map<string, (value?: unknown) => void>();
    const updater = {
      setFeedURL: vi.fn(),
      checkForUpdates: vi.fn(),
      on: vi.fn((event: string, listener: (value?: unknown) => void) =>
        listeners.set(event, listener),
      ),
    };
    const log = vi.fn();
    const stop = startBetaUpdates(
      updater as unknown as Updater,
      { url: origin },
      log,
    );
    return { updater, listeners, log, stop };
  }

  it('checks after the start and then every few hours until it stops', () => {
    const { updater, stop } = setup();
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    vi.advanceTimersByTime(firstUpdateCheckMs);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(updateCheckIntervalMs);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(updateCheckIntervalMs * 3);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('survives failures and tries again', () => {
    const { updater, listeners, log } = setup();
    updater.setFeedURL.mockImplementationOnce(() => {
      throw new Error('not signed');
    });
    vi.advanceTimersByTime(firstUpdateCheckMs);
    listeners.get('error')?.(new Error(`${origin} refused`));
    // The log names the outcome only, never the server's or updater's text.
    expect(log.mock.calls).toEqual([
      [{ event: 'failed' }],
      [{ event: 'failed' }],
    ]);
    vi.advanceTimersByTime(updateCheckIntervalMs);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('keeps a downloaded update for the next start', () => {
    const { updater, listeners, log } = setup();
    listeners.get('update-downloaded')?.();
    vi.advanceTimersByTime(updateCheckIntervalMs * 2);
    expect(log).toHaveBeenCalledExactlyOnceWith({ event: 'downloaded' });
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });
});

describe('Windows installer starts', () => {
  const execPath =
    'C:\\Users\\Sara Ali\\AppData\\Local\\TraceMateBeta\\app-0.1.1\\TraceMateBeta.exe';
  const start = (platform: NodeJS.Platform, ...args: string[]) => {
    const run = vi.fn(
      (_command: string, _args: string[], done: () => void): void => done(),
    );
    const quit = vi.fn();
    const handled = handleSquirrelStart({
      platform,
      argv: [execPath, ...args],
      execPath,
      run,
      quit,
    });
    return { handled, run, quit };
  };

  it.each([
    ['--squirrel-install', '--createShortcut'],
    ['--squirrel-updated', '--createShortcut'],
    ['--squirrel-uninstall', '--removeShortcut'],
  ])('answers %s with %s and quits', (event, command) => {
    const { handled, run, quit } = start('win32', event, '0.1.1');
    expect(handled).toBe(true);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      'C:\\Users\\Sara Ali\\AppData\\Local\\TraceMateBeta\\Update.exe',
      [command, 'TraceMateBeta.exe'],
      quit,
    );
    expect(quit).toHaveBeenCalledOnce();
  });

  it('quits an outdated version without touching shortcuts', () => {
    const { handled, run, quit } = start('win32', '--squirrel-obsolete');
    expect(handled).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledOnce();
  });

  it.each([
    ['win32', []],
    ['win32', ['--squirrel-firstrun']],
    ['win32', ['toString']],
    ['darwin', ['--squirrel-install']],
  ] as const)('starts the app normally on %s with %j', (platform, args) => {
    const { handled, quit } = start(platform, ...args);
    expect(handled).toBe(false);
    expect(quit).not.toHaveBeenCalled();
  });
});

describe('Accessibility request for the Zoom check', () => {
  const setup = (platform: NodeJS.Platform, isBeta: boolean) => {
    const isTrustedAccessibilityClient = vi.fn(() => false);
    const request = createZoomAccessRequest({
      platform,
      beta: isBeta,
      isTrustedAccessibilityClient,
    });
    return { request, isTrustedAccessibilityClient };
  };

  it('asks once per run, and only for a Zoom meeting', () => {
    const { request, isTrustedAccessibilityClient } = setup('darwin', true);
    request('teams');
    request(null);
    expect(isTrustedAccessibilityClient).not.toHaveBeenCalled();
    request('zoom');
    request('zoom');
    expect(isTrustedAccessibilityClient).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('never asks in a development build or on Windows', () => {
    for (const { request, isTrustedAccessibilityClient } of [
      setup('darwin', false),
      setup('win32', true),
    ]) {
      request('zoom');
      expect(isTrustedAccessibilityClient).not.toHaveBeenCalled();
    }
  });
});
