import type { ProjectRoleKey } from '@tracemate/contracts';

export const projectRoles = [
  'owner',
  'leader',
  'reviewer',
  'member',
] as const satisfies readonly ProjectRoleKey[];

const everyRole = projectRoles;

/**
 * Approved capability matrix (SRS "Actors and use cases", ADR 006 and ADR 014).
 * Each future task adds its own capability here when it implements the route.
 * A capability that is absent from this table is denied to every role.
 */
export const capabilityMatrix = {
  'project.read': everyRole,
  'members.read': everyRole,
  'members.manage': ['owner'],
  'settings.manage': ['owner'],
  'meetings.read': everyRole,
  'meetings.manage': ['owner', 'leader'],
  // Only the leader starts a meeting (Features p. 1, FIX-05). Owners and
  // leaders still schedule and end meetings through `meetings.manage`.
  'meetings.start': ['leader'],
  'meetings.join': everyRole,
  'attendance.read': ['owner', 'leader'],
  'recordings.writeOwn': everyRole,
  'presence.reportOwn': everyRole,
  'recordings.readCoverage': ['owner', 'leader'],
  'processing.request': ['owner', 'leader'],
  'processing.rerun': ['owner', 'leader'],
  'processing.read': everyRole,
  'transcripts.read': everyRole,
  'summaries.read': everyRole,
  'reviews.read': ['owner', 'leader', 'reviewer'],
  'reviews.write': ['owner', 'leader', 'reviewer'],
} as const satisfies Record<string, readonly ProjectRoleKey[]>;

export type Capability = keyof typeof capabilityMatrix;

export function hasCapability(
  role: ProjectRoleKey,
  capability: Capability,
): boolean {
  const allowed: readonly ProjectRoleKey[] = capabilityMatrix[capability];
  return allowed.includes(role);
}

export function isProjectRole(value: unknown): value is ProjectRoleKey {
  return (
    typeof value === 'string' &&
    (projectRoles as readonly string[]).includes(value)
  );
}
