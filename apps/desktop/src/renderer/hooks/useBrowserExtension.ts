import { useEffect, useState } from 'react';
import type { BrowserExtensionStatus } from '../../browser-extension';

/**
 * The browser extension's link and connection status from main (Task 2.15).
 * It only reads: the pairing token stays in main and never reaches here.
 * Pass `enabled: false` to skip the subscription for other meeting apps.
 */
export function useBrowserExtension(
  enabled: boolean,
): BrowserExtensionStatus | null {
  const [status, setStatus] = useState<BrowserExtensionStatus | null>(null);

  useEffect(() => {
    const bridge = window.traceMate;
    if (!enabled || !bridge) return undefined;
    let live = true;
    const unsubscribe = bridge.onBrowserExtensionChanged((next) => {
      if (live) setStatus(next);
    });
    void bridge
      .getBrowserExtension()
      .then((first) => {
        if (live) setStatus((current) => current ?? first);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      unsubscribe();
    };
  }, [enabled]);

  return enabled ? status : null;
}
