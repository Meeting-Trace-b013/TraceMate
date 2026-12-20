import type { ProjectRoleKey } from '@tracemate/contracts';

export const projectRoles = [
  'leader',
  'co_leader',
  'member',
] as const satisfies readonly ProjectRoleKey[];

const everyRole = projectRoles;
const meetingManagers = ['leader', 'co_leader'] as const;

/**
 * Approved capability matrix (SRS "Actors and use cases", ADR 006 and ADR 014).
 * Each future task adds its own capability here when it implements the route.
 * A capability that is absent from this table is denied to every role.
 */
export const capabilityMatrix = {
  'project.read': everyRole,
  'members.read': everyRole,
  'members.invite': meetingManagers,
  'members.manageRoles': ['leader'],
  'settings.manage': ['leader'],
  'project.delete': ['leader'],
  'meetings.read': everyRole,
  'meetings.manage': meetingManagers,
  'meetings.join': everyRole,
  'attendance.read': meetingManagers,
  'recordings.writeOwn': everyRole,
  'presence.reportOwn': everyRole,
  'recordings.readCoverage': meetingManagers,
  'processing.request': meetingManagers,
  'processing.rerun': meetingManagers,
  'processing.read': everyRole,
  'transcripts.read': everyRole,
  'summaries.read': everyRole,
  'reviews.read': meetingManagers,
  'reviews.write': meetingManagers,
} as const satisfies Record<string, readonly ProjectRoleKey[]>;

export type Capability = keyof typeof capabilityMatrix;

export function hasCapability(
  role: ProjectRoleKey,
  capability: Capability,
  canReview = false,
): boolean {
  if (
    canReview &&
    (capability === 'reviews.read' || capability === 'reviews.write')
  )
    return true;
  const allowed: readonly ProjectRoleKey[] = capabilityMatrix[capability];
  return allowed.includes(role);
}

export function isProjectRole(value: unknown): value is ProjectRoleKey {
  return (
    typeof value === 'string' &&
    (projectRoles as readonly string[]).includes(value)
  );
}
