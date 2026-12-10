import {
  browserExtensionChangedChannel,
  copyExtensionPairingCodeChannel,
  getBrowserExtensionChannel,
  type DesktopResult,
} from '../../bridge';
import {
  pairingCodeClipboardMs,
  type BrowserExtensionStatus,
} from '../../browser-extension';
import type { IpcHandler } from '../account-ipc';
import { isTrustedRendererUrl } from '../permissions';

export interface PairingClipboard {
  writeText(text: string): void;
  /** Electron 45 returns a promise. */
  readText(): string | Promise<string>;
  clear(): void;
}

/**
 * Renderer access to the browser extension (Task 2.15, ADR 026): read its
 * status and copy the pairing code. Main copies the code itself, so the
 * token never enters the renderer, and clears it from the clipboard after a
 * minute if it is still there. Register with `registerTrustedHandlers`,
 * which checks the sender first.
 */
export function createBrowserExtensionHandlers({
  status,
  pairingCode,
  clipboard,
}: {
  status(): BrowserExtensionStatus;
  pairingCode(): string | null;
  clipboard: PairingClipboard;
}): Record<string, IpcHandler> {
  let clearTimer: ReturnType<typeof setTimeout> | null = null;
  return {
    [getBrowserExtensionChannel]: async () => status(),
    [copyExtensionPairingCodeChannel]: async (): Promise<
      DesktopResult<null>
    > => {
      const code = pairingCode();
      if (!code) {
        return {
          ok: false,
          error: {
            kind: 'configuration',
            message:
              'The browser extension link is not running, so there is no pairing code.',
          },
        };
      }
      clipboard.writeText(code);
      if (clearTimer !== null) clearTimeout(clearTimer);
      clearTimer = setTimeout(() => {
        clearTimer = null;
        void Promise.resolve(clipboard.readText())
          .then((current) => {
            if (current === code) clipboard.clear();
          })
          .catch(() => undefined);
      }, pairingCodeClipboardMs);
      clearTimer.unref?.();
      return { ok: true, value: null };
    },
  };
}

export interface StatusTarget {
  isDestroyed(): boolean;
  getURL(): string;
  send(channel: string, status: BrowserExtensionStatus): void;
}

/** Sends status changes only to windows showing the app's own renderer. */
export function createBrowserExtensionBroadcaster(
  targets: () => readonly StatusTarget[],
  rendererUrl: string,
): (status: BrowserExtensionStatus) => void {
  return (status) => {
    for (const target of targets()) {
      if (
        !target.isDestroyed() &&
        isTrustedRendererUrl(target.getURL(), rendererUrl)
      ) {
        target.send(browserExtensionChangedChannel, status);
      }
    }
  };
}
