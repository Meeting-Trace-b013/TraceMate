import {
  clipText,
  isPairing,
  linkHost,
  linkPath,
  maxControlTextLength,
  meetingApps,
  parsePairingCode,
  protocolVersion,
  readingDetails,
  type LinkMessage,
  type LinkResult,
  type LinkStatus,
  type MeetingReading,
  type Pairing,
  type SourceId,
} from '../protocol';

/** The service worker's dependencies, injected so tests run in Node. */
export interface ForwarderDeps {
  extensionId: string;
  extensionVersion: string;
  loadPairing(): Promise<unknown>;
  savePairing(pairing: Pairing | null): Promise<void>;
  fetch(url: string, init: RequestInit): Promise<{ status: number }>;
  now(): number;
  /** 16 random bytes as base64url. */
  nonce(): string;
}

/** What Chrome tells the service worker about a message's sender. */
export interface Sender {
  id?: string;
  url?: string;
  frameId?: number;
  tab?: { id?: number };
}

export type Response =
  | { ok: true; status: LinkStatus }
  | { ok: false; error: 'invalid-code' | 'refused' };

const meetOrigin = 'https://meet.google.com';

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Re-validates a content-script reading before it leaves the browser. */
export function readReading(value: unknown): MeetingReading | null {
  if (!isRecord(value)) return null;
  const { app, state, detail, controlText, observedAt } = value;
  if (!(meetingApps as readonly unknown[]).includes(app)) return null;
  if (!(readingDetails as readonly unknown[]).includes(detail)) return null;
  const known = state === 'muted' || state === 'unmuted';
  if (!(known || state === 'unknown') || known !== (detail === 'read')) {
    return null;
  }
  if (
    !(controlText === null || typeof controlText === 'string') ||
    typeof observedAt !== 'number' ||
    !Number.isFinite(observedAt)
  ) {
    return null;
  }
  const text = controlText === null ? null : clipText(controlText.trim());
  return {
    app: app as MeetingReading['app'],
    state,
    detail: detail as MeetingReading['detail'],
    controlText:
      text && text.length > 0 && text.length <= maxControlTextLength
        ? text
        : null,
    observedAt,
  };
}

/**
 * Forwards readings from Meet tabs to the desktop app on the same computer.
 * It accepts content-script messages only from this extension's own content
 * script in a Meet tab's top frame, and pairing requests only from its own
 * popup. Web pages cannot message it: the manifest declares no
 * `externally_connectable` web origins and the service worker registers no
 * external message listener.
 */
export function createForwarder(deps: ForwarderDeps) {
  const reportingTabs = new Set<number>();
  let result: LinkResult | null = null;
  let lastContactAt: number | null = null;
  let cached: Pairing | null | undefined;

  async function pairing(): Promise<Pairing | null> {
    if (cached === undefined) {
      const stored = await deps.loadPairing().catch(() => null);
      cached = isPairing(stored) ? stored : null;
    }
    return cached;
  }

  function envelope() {
    return {
      v: protocolVersion,
      nonce: deps.nonce(),
      sentAt: deps.now(),
      extensionVersion: deps.extensionVersion,
    } as const;
  }

  async function deliver(message: LinkMessage): Promise<LinkResult> {
    const current = await pairing();
    if (!current) {
      result = 'unpaired';
      return result;
    }
    try {
      const response = await deps.fetch(
        `http://${linkHost}:${current.port}${linkPath}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${current.token}`,
          },
          body: JSON.stringify(message),
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
        },
      );
      if (response.status === 204) {
        result = 'connected';
        lastContactAt = deps.now();
      } else {
        result = response.status === 401 ? 'unauthorized' : 'rejected';
      }
    } catch {
      result = 'unreachable';
    }
    return result;
  }

  async function status(): Promise<LinkStatus> {
    const current = await pairing();
    return {
      paired: current !== null,
      port: current?.port ?? null,
      result,
      lastContactAt,
    };
  }

  function isMeetContentScript(sender: Sender): sender is Sender & {
    tab: { id: number };
  } {
    return (
      sender.id === deps.extensionId &&
      typeof sender.tab?.id === 'number' &&
      sender.frameId === 0 &&
      originOf(sender.url) === meetOrigin
    );
  }

  function isOwnPage(sender: Sender): boolean {
    // Compared as a prefix: only Chrome gives extension URLs a real origin.
    return (
      sender.id === deps.extensionId &&
      sender.tab === undefined &&
      (sender.url?.startsWith(`chrome-extension://${deps.extensionId}/`) ??
        false)
    );
  }

  const refused: Response = { ok: false, error: 'refused' };

  return {
    hello: () => deliver({ ...envelope(), kind: 'hello' }),

    status,

    async tabRemoved(tabId: number): Promise<void> {
      if (!reportingTabs.delete(tabId)) return;
      await deliver({ ...envelope(), kind: 'closed', source: `tab-${tabId}` });
    },

    async handle(message: unknown, sender: Sender): Promise<Response> {
      if (!isRecord(message)) return refused;

      if (
        message.type === 'meeting-reading' ||
        message.type === 'meeting-closed'
      ) {
        if (!isMeetContentScript(sender)) return refused;
        const source: SourceId = `tab-${sender.tab.id}`;
        if (message.type === 'meeting-closed') {
          reportingTabs.delete(sender.tab.id);
          await deliver({ ...envelope(), kind: 'closed', source });
        } else {
          const reading = readReading(message.reading);
          if (!reading) return refused;
          reportingTabs.add(sender.tab.id);
          await deliver({ ...envelope(), kind: 'report', source, ...reading });
        }
        return { ok: true, status: await status() };
      }

      if (!isOwnPage(sender)) return refused;
      switch (message.type) {
        case 'status':
          return { ok: true, status: await status() };
        case 'pair': {
          const parsed = parsePairingCode(message.code);
          if (!parsed) return { ok: false, error: 'invalid-code' };
          cached = parsed;
          result = null;
          lastContactAt = null;
          await deps.savePairing(parsed);
          await deliver({ ...envelope(), kind: 'hello' });
          return { ok: true, status: await status() };
        }
        case 'unpair':
          cached = null;
          result = 'unpaired';
          lastContactAt = null;
          await deps.savePairing(null);
          return { ok: true, status: await status() };
        default:
          return refused;
      }
    },
  };
}

export type Forwarder = ReturnType<typeof createForwarder>;
