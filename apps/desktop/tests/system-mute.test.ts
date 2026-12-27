import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  createSystemMuteDetectors,
  helperDirectory,
} from '../src/main/mute/system-mute';
import { FakeMuteHelper } from './fakes/mute-helper';

const resourcesPath = join('TraceMate package', 'resources');
const mainDirectory = join('TraceMate checkout', 'out', 'main');
const runtime = { resourcesPath, mainDirectory, microphoneAllowed: () => true };

it.each([
  ['darwin', 'default', 'macos-system-mute', 'tracemate-macos-mute', []],
  [
    'win32',
    'default',
    'windows-system-mute',
    'tracemate-windows-mute.exe',
    ['console'],
  ],
  [
    'win32',
    'communications',
    'windows-system-mute',
    'tracemate-windows-mute.exe',
    ['communications'],
  ],
] as const)(
  'selects the %s helper for %s in development and ASAR builds',
  async (platform, deviceId, detectorId, binary, args) => {
    for (const packaged of [false, true]) {
      const launch = vi.fn(() => new FakeMuteHelper());
      const detectors = createSystemMuteDetectors({
        ...runtime,
        platform,
        deviceId,
        appPath: packaged
          ? join(resourcesPath, 'app.asar')
          : 'TraceMate checkout',
        launch,
      });
      expect(detectors.map(({ id }) => id)).toEqual([detectorId]);
      const detector = detectors[0]!;
      await detector.start();
      await detector.stop();
      const directory = packaged
        ? join(resourcesPath, 'app.asar.unpacked', 'out', 'main')
        : mainDirectory;
      expect(launch).toHaveBeenCalledExactlyOnceWith(
        join(directory, binary),
        args,
      );
    }
  },
);

it('selects no native detector on Linux', () => {
  expect(
    createSystemMuteDetectors({
      ...runtime,
      platform: 'linux',
      deviceId: 'default',
      appPath: 'TraceMate checkout',
    }),
  ).toEqual([]);
});

it('finds unpacked helpers beside a packaged app', () => {
  expect(helperDirectory({ ...runtime, appPath: 'TraceMate checkout' })).toBe(
    mainDirectory,
  );
  expect(
    helperDirectory({ ...runtime, appPath: join(resourcesPath, 'app.asar') }),
  ).toBe(join(resourcesPath, 'app.asar.unpacked', 'out', 'main'));
});
