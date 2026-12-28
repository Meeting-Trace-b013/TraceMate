import type { FeedURLOptions } from 'electron';
import type { BuildProfile } from './build-profile';

/** Where the team server publishes desktop updates (ADR 045). */
export const updatesPath = '/desktop-updates';

/** The installer holds a file lock for a moment after the first start. */
export const firstUpdateCheckMs = 60_000;
export const updateCheckIntervalMs = 4 * 60 * 60_000;

/** The parts of Electron's autoUpdater used here. */
export interface Updater {
  setFeedURL(options: FeedURLOptions): void;
  checkForUpdates(): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'update-downloaded', listener: () => void): unknown;
}

export type UpdateLogEvent = { event: 'downloaded' } | { event: 'failed' };

/**
 * The update feed of this build, or null when it cannot update itself.
 * macOS accepts an update only for an app signed with a certificate.
 */
export function updateFeed(
  profile: BuildProfile,
  platform: NodeJS.Platform,
  arch: string,
): FeedURLOptions | null {
  const origin = URL.parse(profile.apiOrigin ?? '');
  if (!profile.beta || origin?.protocol !== 'https:') return null;
  const directory = `${origin.origin}${updatesPath}/${platform}/${arch}`;
  if (platform === 'win32') return { url: directory };
  if (platform === 'darwin' && profile.macSigned)
    return { url: `${directory}/RELEASES.json`, serverType: 'json' };
  return null;
}

/**
 * Downloads updates in the background. Nothing here restarts TraceMate: a
 * downloaded update is used the next time it opens, so an update can never
 * end a recording.
 */
export function startBetaUpdates(
  updater: Updater,
  feed: FeedURLOptions,
  log: (event: UpdateLogEvent) => void,
): () => void {
  let downloaded = false;
  // An 'error' event without a listener would end the app.
  updater.on('error', () => log({ event: 'failed' }));
  updater.on('update-downloaded', () => {
    downloaded = true;
    log({ event: 'downloaded' });
  });
  const check = () => {
    if (downloaded) return;
    try {
      updater.setFeedURL(feed);
      updater.checkForUpdates();
    } catch {
      log({ event: 'failed' });
    }
  };
  const first = setTimeout(check, firstUpdateCheckMs);
  const repeat = setInterval(check, updateCheckIntervalMs);
  return () => {
    clearTimeout(first);
    clearInterval(repeat);
  };
}
