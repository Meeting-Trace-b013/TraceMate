import { describe, expect, it, vi } from 'vitest';
import {
  createForwarder,
  readReading,
  type Sender,
} from '../src/background/forwarder';
import type { MeetingReading, Pairing } from '../src/protocol';

const extensionId = 'afjhkjapjeflbcfoeenlphbccleeloph';
const token = 'A'.repeat(43);
const pairing: Pairing = { port: 47615, token };
const meetTab: Sender = {
  id: extensionId,
  url: 'https://meet.google.com/abc-defg-hij',
  frameId: 0,
  tab: { id: 7 },
};
const popup: Sender = {
  id: extensionId,
  url: `chrome-extension://${extensionId}/popup.html`,
};
const reading: MeetingReading = {
  app: 'google-meet',
  state: 'muted',
  detail: 'read',
  controlText: 'Turn on microphone (ctrl + d)',
  observedAt: 1_000,
};

function setup(stored: unknown = pairing, status = 204) {
  let saved: unknown = stored;
  let n = 0;
  const fetch = vi.fn<
    (url: string, init: RequestInit) => Promise<{ status: number }>
  >(async () => ({ status }));
  const forwarder = createForwarder({
    extensionId,
    extensionVersion: '0.1.0',
    loadPairing: async () => saved,
    savePairing: async (next) => {
      saved = next;
    },
    fetch,
    now: () => 2_000,
    nonce: () => `nonce${String(n++).padStart(17, '0')}`,
  });
  return { forwarder, fetch, saved: () => saved };
}

function body(call: unknown[] | undefined) {
  return JSON.parse((call?.[1] as RequestInit).body as string);
}

describe('service worker forwarder', () => {
  it('posts a Meet reading to the loopback link with the token', async () => {
    const { forwarder, fetch } = setup();
    const response = await forwarder.handle(
      { type: 'meeting-reading', reading },
      meetTab,
    );
    expect(response).toMatchObject({
      ok: true,
      status: { result: 'connected' },
    });
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('http://127.0.0.1:47615/v1/messages');
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
    });
    expect(body(fetch.mock.calls[0])).toEqual({
      v: 1,
      kind: 'report',
      nonce: 'nonce00000000000000000',
      sentAt: 2_000,
      extensionVersion: '0.1.0',
      source: 'tab-7',
      ...reading,
    });
    // The token travels only in the header, never in the body.
    expect(init.body).not.toContain(token);
  });

  it.each<[string, Sender]>([
    ['another extension', { ...meetTab, id: 'b'.repeat(32) }],
    [
      'a page that is not Meet',
      { ...meetTab, url: 'https://evil.example/meet.google.com' },
    ],
    [
      'a look-alike host',
      { ...meetTab, url: 'https://meet.google.com.evil.example/' },
    ],
    ['plain http Meet', { ...meetTab, url: 'http://meet.google.com/abc' }],
    ['a subframe', { ...meetTab, frameId: 3 }],
    ['a sender without a tab', { id: extensionId, url: meetTab.url }],
    ['the popup', popup],
  ])('refuses a reading from %s', async (_name, sender) => {
    const { forwarder, fetch } = setup();
    await expect(
      forwarder.handle({ type: 'meeting-reading', reading }, sender),
    ).resolves.toEqual({ ok: false, error: 'refused' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each<[string, Sender]>([
    ['a Meet tab', meetTab],
    [
      'another extension',
      {
        ...popup,
        id: 'b'.repeat(32),
        url: `chrome-extension://${'b'.repeat(32)}/popup.html`,
      },
    ],
    [
      'a web page',
      { url: 'https://evil.example/', tab: { id: 1 }, frameId: 0 },
    ],
  ])('refuses pairing requests from %s', async (_name, sender) => {
    const { forwarder, saved } = setup(null);
    await expect(
      forwarder.handle({ type: 'pair', code: `TM1.47615.${token}` }, sender),
    ).resolves.toEqual({ ok: false, error: 'refused' });
    expect(saved()).toBeNull();
  });

  it('pairs from its own popup and says hello', async () => {
    const { forwarder, fetch, saved } = setup(null);
    const response = await forwarder.handle(
      { type: 'pair', code: ` TM1.47999.${'b'.repeat(43)} ` },
      popup,
    );
    expect(saved()).toEqual({ port: 47999, token: 'b'.repeat(43) });
    expect(response).toEqual({
      ok: true,
      status: {
        paired: true,
        port: 47999,
        result: 'connected',
        lastContactAt: 2_000,
      },
    });
    expect(fetch.mock.calls[0]![0]).toBe('http://127.0.0.1:47999/v1/messages');
    expect(body(fetch.mock.calls[0])).toMatchObject({ kind: 'hello' });
  });

  it.each([
    'TM1.47615.short',
    `TM2.47615.${token}`,
    `TM1.80.${token}`,
    `TM1.65000.${token}`,
    `TM1.47615.${token}!`,
    `http://127.0.0.1:47615/?token=${token}`,
    42,
  ])('refuses the pairing code %s', async (code) => {
    const { forwarder, saved } = setup(null);
    await expect(
      forwarder.handle({ type: 'pair', code }, popup),
    ).resolves.toEqual({ ok: false, error: 'invalid-code' });
    expect(saved()).toBeNull();
  });

  it('reports why the desktop did not accept a message', async () => {
    for (const [status, result] of [
      [401, 'unauthorized'],
      [403, 'rejected'],
      [409, 'rejected'],
    ] as const) {
      const { forwarder } = setup(pairing, status);
      await expect(forwarder.hello()).resolves.toBe(result);
    }
    const { forwarder, fetch } = setup();
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(forwarder.hello()).resolves.toBe('unreachable');
  });

  it('sends nothing until paired, and forgets a pairing on request', async () => {
    const unpaired = setup(null);
    await expect(unpaired.forwarder.hello()).resolves.toBe('unpaired');
    expect(unpaired.fetch).not.toHaveBeenCalled();

    const { forwarder, fetch, saved } = setup();
    await forwarder.handle({ type: 'unpair' }, popup);
    expect(saved()).toBeNull();
    await forwarder.handle({ type: 'meeting-reading', reading }, meetTab);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('ignores a stored pairing that is not valid', async () => {
    const { forwarder, fetch } = setup({ port: 47615, token: 'not-a-token' });
    await expect(forwarder.status()).resolves.toMatchObject({ paired: false });
    await forwarder.hello();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('tells the desktop when a reporting tab closes, and only then', async () => {
    const { forwarder, fetch } = setup();
    await forwarder.tabRemoved(7);
    expect(fetch).not.toHaveBeenCalled();
    await forwarder.handle({ type: 'meeting-reading', reading }, meetTab);
    await forwarder.tabRemoved(7);
    expect(body(fetch.mock.calls[1])).toMatchObject({
      kind: 'closed',
      source: 'tab-7',
    });
    await forwarder.tabRemoved(7);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('forwards a page-hide close from the content script', async () => {
    const { forwarder, fetch } = setup();
    await forwarder.handle({ type: 'meeting-closed' }, meetTab);
    expect(body(fetch.mock.calls[0])).toMatchObject({
      kind: 'closed',
      source: 'tab-7',
    });
  });

  it('refuses unknown message types and malformed readings', async () => {
    const { forwarder, fetch } = setup();
    for (const message of [
      null,
      'hello',
      { type: 'eval', code: 'x' },
      {
        type: 'meeting-reading',
        reading: { ...reading, state: 'unmuted', detail: 'ambiguous' },
      },
      { type: 'meeting-reading', reading: { ...reading, app: 'zoom' } },
      {
        type: 'meeting-reading',
        reading: { ...reading, observedAt: Number.NaN },
      },
    ]) {
      await expect(forwarder.handle(message, meetTab)).resolves.toEqual({
        ok: false,
        error: 'refused',
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('reading validation in the service worker', () => {
  it('trims and caps control text', () => {
    expect(
      readReading({ ...reading, controlText: `  ${'y'.repeat(250)}  ` })
        ?.controlText,
    ).toHaveLength(200);
    expect(
      readReading({ ...reading, controlText: '   ' })?.controlText,
    ).toBeNull();
  });

  it('requires unknown for every detail except read', () => {
    expect(
      readReading({ ...reading, state: 'unknown', detail: 'read' }),
    ).toBeNull();
    expect(
      readReading({
        ...reading,
        state: 'unknown',
        detail: 'not-in-call',
        controlText: null,
      }),
    ).toMatchObject({ state: 'unknown' });
  });
});
