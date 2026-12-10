import type { ContentMessage } from './protocol';
import { readMeetMicrophone } from './meet/detect';
import { createMeetWatcher } from './meet/watcher';

/**
 * Google Meet content script. It runs only on https://meet.google.com/*,
 * reads the participant's own microphone toggle and hands each reading to
 * the extension's service worker. It never contacts the network itself.
 */

function post(message: ContentMessage): void {
  try {
    // After the extension is reloaded or disabled this script is orphaned
    // and `runtime.id` disappears. Stop, so the desktop times the tab out
    // and reports unknown.
    if (!chrome.runtime.id) throw new Error('Extension context invalidated.');
    void chrome.runtime.sendMessage(message).catch(() => undefined);
  } catch {
    watcher.stop();
  }
}

const watcher = createMeetWatcher({
  app: 'google-meet',
  target: document.documentElement,
  read: () => readMeetMicrophone(document),
  send: (reading) => post({ type: 'meeting-reading', reading }),
  createObserver: (callback) => new MutationObserver(callback),
});

window.addEventListener('pagehide', () => {
  if (!watcher.running) return;
  watcher.stop();
  post({ type: 'meeting-closed' });
});

window.addEventListener('pageshow', (event) => {
  if (event.persisted) watcher.start();
});

watcher.start();
