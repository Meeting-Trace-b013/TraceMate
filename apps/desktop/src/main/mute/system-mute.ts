import { basename, join } from 'node:path';
import type { MuteDetector } from './detector';
import { createMacOSSystemMuteDetector } from './macos-system-mute';
import type { HelperDetectorOptions } from './system-mute-helper';
import { createWindowsSystemMuteDetector } from './windows-system-mute';

interface Options extends Omit<
  HelperDetectorOptions,
  'binding' | 'helperPath'
> {
  platform: NodeJS.Platform;
  deviceId: string;
  appPath: string;
  resourcesPath: string;
  mainDirectory: string;
}

/** Executables cannot run from inside Electron's ASAR, so they are unpacked. */
export function helperDirectory({
  appPath,
  resourcesPath,
  mainDirectory,
}: Pick<Options, 'appPath' | 'resourcesPath' | 'mainDirectory'>): string {
  return basename(appPath) === 'app.asar'
    ? join(resourcesPath, 'app.asar.unpacked', 'out', 'main')
    : mainDirectory;
}

/** Select the native adapter for the operating system's own microphone mute. */
export function createSystemMuteDetectors({
  platform,
  appPath,
  resourcesPath,
  mainDirectory,
  ...options
}: Options): MuteDetector[] {
  const directory = helperDirectory({ appPath, resourcesPath, mainDirectory });

  switch (platform) {
    case 'darwin':
      return [
        createMacOSSystemMuteDetector({
          ...options,
          helperPath: join(directory, 'tracemate-macos-mute'),
        }),
      ];
    case 'win32':
      return [
        createWindowsSystemMuteDetector({
          ...options,
          helperPath: join(directory, 'tracemate-windows-mute.exe'),
        }),
      ];
    default:
      return [];
  }
}
