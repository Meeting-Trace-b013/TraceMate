/**
 * Realtime signals (ADR 038, FIX-07). Shared by main, preload and renderer, so
 * this file holds types and pure functions only.
 *
 * A signal says that something changed. It never carries data: the renderer
 * reads the new state from the normal routes, which apply the caller's role.
 * `resync` is made by this desktop when its stream connects or reconnects. It
 * means "read everything again", which repairs any signal that was missed while
 * the stream was down.
 */

export const realtimeTopics = [
  'projects',
  'members',
  'meetings',
  'attendance',
  'meeting-consent',
  'processing',
  // The account's own recording consent changed (ADR 037). Sent only to that
  // account's devices, with no project or meeting.
  'consent',
  // A task of the project was created or changed (FR-016, FR-030).
  'tasks',
  // The project's review queue changed. Sent only to its reviewers (FR-015).
  'reviews',
] as const;

export type RealtimeTopic = (typeof realtimeTopics)[number];

export type RealtimeSignal =
  | {
      kind: 'signal';
      topic: RealtimeTopic;
      projectId: string | null;
      meetingId: string | null;
    }
  | { kind: 'resync' };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function isTopic(value: unknown): value is RealtimeTopic {
  return (
    typeof value === 'string' &&
    (realtimeTopics as readonly string[]).includes(value)
  );
}

function optionalId(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && uuid.test(value)
    ? value.toLowerCase()
    : undefined;
}

/** Validates what the server sent. Anything unexpected is dropped. */
export function parseRealtimeSignal(value: unknown): RealtimeSignal | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const { topic, projectId, meetingId } = value as Record<string, unknown>;
  if (!isTopic(topic)) return null;
  const project = optionalId(projectId);
  const meeting = optionalId(meetingId);
  if (project === undefined || meeting === undefined) return null;
  return { kind: 'signal', topic, projectId: project, meetingId: meeting };
}

/**
 * Whether a signal can concern what a view shows. A signal without a project
 * or meeting concerns every view of its topic. One that names a project or
 * meeting concerns the view of that project or meeting.
 */
export function concerns(
  signal: RealtimeSignal,
  topics: readonly RealtimeTopic[],
  scope: { projectId?: string | null; meetingId?: string | null } = {},
): boolean {
  if (signal.kind === 'resync') return true;
  if (!topics.includes(signal.topic)) return false;
  const projectId = scope.projectId?.toLowerCase();
  const meetingId = scope.meetingId?.toLowerCase();
  if (projectId && signal.projectId && signal.projectId !== projectId) {
    return false;
  }
  if (meetingId && signal.meetingId && signal.meetingId !== meetingId) {
    return false;
  }
  return true;
}
