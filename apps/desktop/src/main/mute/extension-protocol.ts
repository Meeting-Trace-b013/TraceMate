import { maxControlTextLength } from './detector';

/**
 * The messages the TraceMate browser extension sends over the local link
 * (Task 2.15, ADR 026). The extension builds them in
 * `apps/browser-extension/src/protocol.ts`; main trusts none of it and
 * validates every field here. A message carries a mute observation only.
 */

export const extensionProtocolVersion = 1;
export const extensionLinkHost = '127.0.0.1';
export const defaultExtensionLinkPort = 47615;
export const extensionLinkPath = '/v1/messages';
/** A report is a few hundred bytes. Anything over this is refused unread. */
export const maxExtensionMessageBytes = 4_096;
/** A message older than this, or a reading older than its message, is stale. */
export const maxExtensionMessageAgeMs = 10_000;
/** Both ends read the same clock, so allow only scheduling jitter ahead. */
export const maxExtensionClockSkewMs = 2_000;

/**
 * The ID of the unpacked development build. Chrome and Edge derive it from
 * the public `key` in the extension's manifest, so it is the same on every
 * computer. A store build gets another ID: see TRACEMATE_EXTENSION_IDS.
 */
export const developmentExtensionId = 'afjhkjapjeflbcfoeenlphbccleeloph';

export const extensionReadingDetails = [
  'read',
  'not-in-call',
  'control-not-found',
  'ambiguous',
  'unreadable',
] as const;
export type ExtensionReadingDetail = (typeof extensionReadingDetails)[number];

export const extensionMeetingApps = ['google-meet'] as const;
export type ExtensionMeetingApp = (typeof extensionMeetingApps)[number];

interface Envelope {
  nonce: string;
  sentAt: number;
  extensionVersion: string;
}

export type ExtensionMessage =
  | (Envelope & { kind: 'hello' })
  | (Envelope & { kind: 'closed'; source: string })
  | (Envelope & {
      kind: 'report';
      source: string;
      app: ExtensionMeetingApp;
      state: 'muted' | 'unmuted' | 'unknown';
      detail: ExtensionReadingDetail;
      controlText: string | null;
      observedAt: number;
    });

const envelopeKeys = ['v', 'kind', 'nonce', 'sentAt', 'extensionVersion'];
const keysByKind: Record<ExtensionMessage['kind'], readonly string[]> = {
  hello: envelopeKeys,
  closed: [...envelopeKeys, 'source'],
  report: [
    ...envelopeKeys,
    'source',
    'app',
    'state',
    'detail',
    'controlText',
    'observedAt',
  ],
};

const noncePattern = /^[A-Za-z0-9_-]{22}$/u;
const versionPattern = /^\d{1,5}(\.\d{1,5}){0,3}$/u;
const sourcePattern = /^tab-\d{1,10}$/u;
// C0 and C1 control characters never appear in a button label.
const controlCharacters = /\p{Cc}/u;

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function hasExactKeys(
  record: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const own = Object.keys(record);
  return own.length === keys.length && own.every((key) => keys.includes(key));
}

function isOneOf<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return (
    typeof value === 'string' && (values as readonly string[]).includes(value)
  );
}

/**
 * Validates one decoded message. Unknown or missing fields, a wrong type, an
 * inconsistent state and detail, control characters or overlong text all
 * refuse the whole message. Freshness and replay are checked by the link.
 */
export function parseExtensionMessage(value: unknown): ExtensionMessage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    record.v !== extensionProtocolVersion ||
    !isOneOf(['hello', 'closed', 'report'] as const, record.kind) ||
    !hasExactKeys(record, keysByKind[record.kind]) ||
    typeof record.nonce !== 'string' ||
    !noncePattern.test(record.nonce) ||
    !isTime(record.sentAt) ||
    typeof record.extensionVersion !== 'string' ||
    !versionPattern.test(record.extensionVersion)
  ) {
    return null;
  }
  const envelope: Envelope = {
    nonce: record.nonce,
    sentAt: record.sentAt,
    extensionVersion: record.extensionVersion,
  };
  if (record.kind === 'hello') return { ...envelope, kind: 'hello' };
  if (typeof record.source !== 'string' || !sourcePattern.test(record.source)) {
    return null;
  }
  if (record.kind === 'closed') {
    return { ...envelope, kind: 'closed', source: record.source };
  }

  const { app, state, detail, controlText, observedAt } = record;
  const known = state === 'muted' || state === 'unmuted';
  if (
    !isOneOf(extensionMeetingApps, app) ||
    !isOneOf(extensionReadingDetails, detail) ||
    !(known || state === 'unknown') ||
    known !== (detail === 'read') ||
    !isTime(observedAt) ||
    observedAt > record.sentAt ||
    record.sentAt - observedAt > maxExtensionMessageAgeMs
  ) {
    return null;
  }
  if (
    controlText !== null &&
    (typeof controlText !== 'string' ||
      controlText.trim().length === 0 ||
      controlText.length > maxControlTextLength ||
      controlCharacters.test(controlText))
  ) {
    return null;
  }
  return {
    ...envelope,
    kind: 'report',
    source: record.source,
    app,
    // Both narrowed by the checks above.
    state: state as 'muted' | 'unmuted' | 'unknown',
    detail,
    controlText: controlText as string | null,
    observedAt,
  };
}
