import type {
  MeetingCreate,
  MeetingTransition,
  MicrophoneReadiness,
  MuteMode,
  ParticipantJoin,
  PauseReason,
  RecordingHeartbeat,
} from '@tracemate/contracts';

export function fields(
  value: unknown,
  keys: string[],
): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return;
  const body = value as Record<string, unknown>;
  if (
    Object.keys(body).length === keys.length &&
    keys.every((key) => Object.hasOwn(body, key))
  ) {
    return body;
  }
}

export function utcTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const match =
    /^(\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2})(?:\.(\d+))?[Zz]$/.exec(value);
  if (!match || value.startsWith('0000')) return;
  const canonical = `${match[1]!.toUpperCase()}.${(match[2] ?? '').slice(0, 3).padEnd(3, '0')}Z`;
  const date = new Date(canonical);
  if (Number.isFinite(date.valueOf()) && date.toISOString() === canonical)
    return canonical;
}

export function readMeetingCreate(value: unknown): MeetingCreate | undefined {
  const body = fields(value, ['title', 'startsAt']);
  if (!body || typeof body.title !== 'string') return;
  const title = body.title.trim();
  const startsAt = utcTimestamp(body.startsAt);
  if (title && !/[\p{Cc}\p{Surrogate}]/u.test(title) && startsAt)
    return { title, startsAt };
}

export function readMeetingTransition(
  value: unknown,
): MeetingTransition | undefined {
  const status = fields(value, ['status'])?.status;
  if (status === 'in_progress' || status === 'ended') return { status };
}

export function readParticipantJoin(
  value: unknown,
): ParticipantJoin | undefined {
  const conferenceApp = fields(value, ['conferenceApp'])?.conferenceApp;
  switch (conferenceApp) {
    case 'teams':
    case 'zoom':
    case 'google_meet':
    case 'discord':
    case 'other':
      return { conferenceApp };
  }
}

const pauseReasons: readonly PauseReason[] = [
  'mute_detected',
  'mute_unavailable',
  'manual',
  'device_interrupted',
  'permission_lost',
];

function isPauseReason(value: unknown): value is PauseReason {
  return pauseReasons.includes(value as PauseReason);
}

/**
 * Heartbeats report the live mode, and Default is the only one (ADR 042). A
 * desktop still reporting the retired Strict mode is refused.
 */
function isMuteMode(value: unknown): value is MuteMode {
  return value === 'default';
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Reads a recorder heartbeat (FR-019). The body has exactly the six contract
 * fields, so raw mute button text and device details cannot arrive as extras
 * (the contract keeps them on the laptop). A paused report needs a reason and
 * any other status must have none, which is stricter than the draft schema.
 */
export function readRecordingHeartbeat(
  value: unknown,
): RecordingHeartbeat | undefined {
  const body = fields(value, [
    'status',
    'pauseReason',
    'muteMode',
    'chunksSaved',
    'chunksUploaded',
    'chunksWaiting',
  ]);
  if (!body) return;
  const { status, pauseReason, muteMode } = body;
  const { chunksSaved, chunksUploaded, chunksWaiting } = body;
  if (
    !isMuteMode(muteMode) ||
    !isCount(chunksSaved) ||
    !isCount(chunksUploaded) ||
    !isCount(chunksWaiting)
  )
    return;
  const counts = { muteMode, chunksSaved, chunksUploaded, chunksWaiting };
  if (status === 'paused')
    return isPauseReason(pauseReason)
      ? { status, pauseReason, ...counts }
      : undefined;
  if ((status === 'idle' || status === 'recording') && pauseReason === null)
    return { status, pauseReason, ...counts };
}

const microphoneReadiness = new Set<MicrophoneReadiness>([
  'ready',
  'no_permission',
  'no_device',
]);

/** Exactly `{ microphone }` with a known value (FR-039). Nothing else. */
export function readMicrophoneReport(
  value: unknown,
): MicrophoneReadiness | undefined {
  const microphone = fields(value, ['microphone'])?.microphone;
  return typeof microphone === 'string' &&
    microphoneReadiness.has(microphone as MicrophoneReadiness)
    ? (microphone as MicrophoneReadiness)
    : undefined;
}
