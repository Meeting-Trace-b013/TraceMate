import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createForwarder,
  type Sender,
} from '../../browser-extension/src/background/forwarder';
import type { MeetingReading } from '../../browser-extension/src/protocol';
import {
  browserDetectorId,
  createBrowserExtensionDetector,
  createBrowserMeetingTracker,
} from '../src/main/mute/browser-extension-detector';
import {
  createLoopbackExtensionLink,
  extensionOrigin,
  type LoopbackExtensionLink,
} from '../src/main/mute/extension-link';
import { developmentExtensionId } from '../src/main/mute/extension-protocol';
import { loadOrCreateExtensionToken } from '../src/main/mute/extension-token';
import { createRecordingPolicyController } from '../src/main/mute/policy-controller';
import { createScriptedDetector } from '../src/main/mute/scripted-detector';

/**
 * End to end in Node: main's real loopback link, token file, tracker,
 * detector and policy controller, with the extension's real service-worker
 * forwarder standing in for Chrome. The fetch wrapper adds the Origin header
 * exactly as Chrome does for an extension's service worker.
 */

const extensionId = developmentExtensionId;
const popup: Sender = {
  id: extensionId,
  url: `chrome-extension://${extensionId}/popup.html`,
};
const meetTab: Sender = {
  id: extensionId,
  url: 'https://meet.google.com/abc-defg-hij',
  frameId: 0,
  tab: { id: 42 },
};

function reading(state: 'muted' | 'unmuted'): MeetingReading {
  return {
    app: 'google-meet',
    state,
    detail: 'read',
    controlText:
      state === 'muted'
        ? 'Turn on microphone (ctrl + d)'
        : 'Turn off microphone (ctrl + d)',
    observedAt: Date.now(),
  };
}

describe('browser extension to recording decision, end to end', () => {
  let directory: string;
  let link: LoopbackExtensionLink | null = null;

  afterEach(async () => {
    await link?.stop();
    link = null;
    await rm(directory, { recursive: true, force: true });
  });

  async function setup() {
    directory = await mkdtemp(join(tmpdir(), 'tracemate-extension-e2e-'));
    const tokenPath = join(directory, 'extension-link.json');
    // Pairing codes accept ports 1024 to 49151 only, and port 0 picks an
    // ephemeral port above that range, so try free ports inside it.
    for (let attempt = 0; attempt < 20 && !link; attempt += 1) {
      const candidate = createLoopbackExtensionLink({
        port: 40_000 + Math.floor(Math.random() * 9_000),
        allowedOrigins: [extensionOrigin(extensionId)],
        loadToken: () =>
          loadOrCreateExtensionToken({
            path: tokenPath,
            files: {
              read: (path) => readFile(path, 'utf8'),
              write: (path, data) => writeFile(path, data, { mode: 0o600 }),
            },
          }),
      });
      try {
        await candidate.start();
        link = candidate;
      } catch {
        // The port is taken. Try another.
      }
    }
    if (!link) throw new Error('No free loopback port in range.');
    const tracker = createBrowserMeetingTracker({ link });
    const mic = createScriptedDetector({
      id: 'os-mic',
      kind: 'system-microphone',
    });
    const controller = createRecordingPolicyController({
      consent: 'granted',
      detectors: [mic, createBrowserExtensionDetector({ tracker })],
      resumeSettleMs: 5,
      unknownNoticeDelayMs: 0,
    });
    await controller.start();
    mic.report('unmuted');

    let stored: unknown = null;
    const bodies: string[] = [];
    let counter = 0;
    const forwarder = createForwarder({
      extensionId,
      extensionVersion: '0.1.0',
      loadPairing: async () => stored,
      savePairing: async (pairing) => {
        stored = pairing;
      },
      fetch: async (url, init) => {
        bodies.push(String(init.body));
        const response = await fetch(url, {
          ...init,
          headers: {
            ...(init.headers as Record<string, string>),
            origin: extensionOrigin(extensionId),
          },
        });
        return { status: response.status };
      },
      now: () => Date.now(),
      nonce: () => `e2e${String((counter += 1)).padStart(19, '0')}`,
    });
    return { link, tracker, controller, forwarder, bodies, tokenPath };
  }

  const decision = (
    controller: Awaited<ReturnType<typeof setup>>['controller'],
  ) => controller.snapshot().decision;
  const meetCheck = (
    controller: Awaited<ReturnType<typeof setup>>['controller'],
  ) =>
    controller.snapshot().checks.find((c) => c.detectorId === browserDetectorId)
      ?.observation;

  it('pairs, follows Meet mute changes and refuses forged and replayed reports', async () => {
    const {
      link: running,
      tracker,
      controller,
      forwarder,
      bodies,
      tokenPath,
    } = await setup();

    // No extension is connected yet: the Meet check is unknown, so recording
    // continues and the check is disclosed (ADR 042).
    expect(decision(controller)).toMatchObject({
      state: 'recording',
      allowedUnknown: [browserDetectorId],
    });

    // The participant pastes the desktop's pairing code into the popup.
    const code = running.pairingCode()!;
    expect(JSON.parse(await readFile(tokenPath, 'utf8')).token).toBe(
      code.split('.')[2],
    );
    await expect(
      forwarder.handle({ type: 'pair', code }, popup),
    ).resolves.toMatchObject({
      ok: true,
      status: { paired: true, result: 'connected' },
    });
    expect(tracker.status()).toMatchObject({
      connected: true,
      meeting: 'none',
    });

    // The content script reports unmuted: the check becomes known.
    await forwarder.handle(
      { type: 'meeting-reading', reading: reading('unmuted') },
      meetTab,
    );
    await vi.waitFor(() =>
      expect(decision(controller)).toMatchObject({
        state: 'recording',
        allowedUnknown: [],
      }),
    );
    expect(meetCheck(controller)?.state).toBe('unmuted');
    const unmutedBody = bodies.at(-1)!;

    // Muted in Meet: the pause applies as soon as the report arrives.
    const sentAt = performance.now();
    await forwarder.handle(
      { type: 'meeting-reading', reading: reading('muted') },
      meetTab,
    );
    expect(decision(controller)).toMatchObject({
      state: 'paused',
      pauseReason: 'mute_detected',
    });
    expect(performance.now() - sentAt).toBeLessThan(500);
    const check = controller
      .snapshot()
      .checks.find((c) => c.detectorId === browserDetectorId);
    expect(check?.observation).toMatchObject({
      state: 'muted',
      controlText: 'Turn on microphone (ctrl + d)',
    });

    // A web page forges "unmuted" with and without guessing the format.
    const url = `http://127.0.0.1:${running.port}/v1/messages`;
    const forged = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example',
      },
      body: unmutedBody.replace(
        /"nonce":"[^"]+"/u,
        '"nonce":"forgedforgedforgedforg"',
      ),
    });
    expect(forged.status).toBe(403);
    const simple = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://evil.example' },
      body: unmutedBody,
    });
    expect(simple.status).toBe(403);

    // A local replay of the captured unmuted report, token and all.
    const replay = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: extensionOrigin(extensionId),
        authorization: `Bearer ${code.split('.')[2]}`,
      },
      body: unmutedBody,
    });
    expect(replay.status).toBe(409);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(decision(controller).pauseReason).toBe('mute_detected');

    // The tab closes: unknown, so recording continues and is disclosed.
    await forwarder.handle(
      { type: 'meeting-reading', reading: reading('unmuted') },
      meetTab,
    );
    await vi.waitFor(() =>
      expect(decision(controller).state).toBe('recording'),
    );
    await forwarder.tabRemoved(42);
    expect(decision(controller)).toMatchObject({
      state: 'recording',
      allowedUnknown: [browserDetectorId],
    });
    expect(meetCheck(controller)?.state).toBe('unknown');
    expect(tracker.status().meeting).toBe('none');

    // A wrong pairing code is refused and changes nothing.
    await forwarder.handle(
      { type: 'pair', code: `TM1.${running.port}.${'W'.repeat(43)}` },
      popup,
    );
    await expect(forwarder.status()).resolves.toMatchObject({
      result: 'unauthorized',
    });
    await forwarder.handle(
      { type: 'meeting-reading', reading: reading('unmuted') },
      meetTab,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The refused report never reaches the check.
    expect(meetCheck(controller)?.state).toBe('unknown');
  });

  it('keeps the token stable across restarts of the link', async () => {
    const first = await setup();
    const code = first.link.pairingCode()!;
    await first.link.stop();
    await first.link.start();
    expect(first.link.pairingCode()!.split('.')[2]).toBe(code.split('.')[2]);
  });
});
