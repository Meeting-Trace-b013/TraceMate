import { createForwarder } from './background/forwarder';
import type { Pairing } from './protocol';

/**
 * The extension's service worker. It forwards Meet readings to the desktop
 * app over the loopback link and answers the popup. It registers no
 * external message listener, so web pages and other extensions cannot reach
 * it. The pairing token stays here and in `storage.local`; content scripts
 * and pages never see it.
 */

const pairingKey = 'pairing';
const heartbeatAlarm = 'tracemate-heartbeat';

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

const forwarder = createForwarder({
  extensionId: chrome.runtime.id ?? '',
  extensionVersion: chrome.runtime.getManifest().version,
  loadPairing: async () =>
    (await chrome.storage.local.get(pairingKey))[pairingKey],
  savePairing: (pairing: Pairing | null) =>
    pairing
      ? chrome.storage.local.set({ [pairingKey]: pairing })
      : chrome.storage.local.remove(pairingKey),
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  nonce: () => base64url(crypto.getRandomValues(new Uint8Array(16))),
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  forwarder
    .handle(message, sender)
    .then(sendResponse, () => sendResponse({ ok: false, error: 'refused' }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void forwarder.tabRemoved(tabId);
});

// A slow presence heartbeat, so the desktop can show that the extension is
// installed and paired even when no Meet tab is open. Readings from a Meet
// tab carry their own, faster heartbeat.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === heartbeatAlarm) void forwarder.hello();
});

async function ensureHeartbeat(): Promise<void> {
  if (!(await chrome.alarms.get(heartbeatAlarm))) {
    chrome.alarms.create(heartbeatAlarm, { periodInMinutes: 0.5 });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void ensureHeartbeat();
  void forwarder.hello();
});
chrome.runtime.onStartup.addListener(() => {
  void ensureHeartbeat();
  void forwarder.hello();
});
void ensureHeartbeat();
