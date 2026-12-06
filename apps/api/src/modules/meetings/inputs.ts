import type {
  ConsentWrite,
  MeetingCreate,
  MeetingTransition,
  ParticipantJoin,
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

export function readConsentWrite(value: unknown): ConsentWrite | undefined {
  const body = fields(value, ['decision', 'noticeVersion']);
  if (!body || typeof body.noticeVersion !== 'string' || !body.noticeVersion)
    return;
  const { decision, noticeVersion } = body;
  if (
    decision === 'granted' ||
    decision === 'declined' ||
    decision === 'withdrawn'
  ) {
    return { decision, noticeVersion };
  }
}
