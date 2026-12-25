import type { ProjectRoleKey } from '@tracemate/contracts';

export const projectRoles = [
  'leader',
  'co_leader',
  'member',
] as const satisfies readonly ProjectRoleKey[];

const everyRole = projectRoles;
const projectManagers = ['leader', 'co_leader'] as const;

/**
 * Approved capability matrix (SRS "Actors and use cases", ADR 039 for the
 * three roles). Meeting Host powers are a separate gate (ADR 040).
 * Each future task adds its own capability here when it implements the route.
 * A capability that is absent from this table is denied to every role.
 */
export const capabilityMatrix = {
  'project.read': everyRole,
  'members.read': everyRole,
  'members.invite': projectManagers,
  'members.manageRoles': ['leader'],
  'settings.manage': ['leader'],
  'project.delete': ['leader'],
  // Archiving a project and reopening it (FEAT-11, ADR 043).
  'project.archive': ['leader'],
  'meetings.read': everyRole,
  'meetings.create': everyRole,
  // Deleting a scheduled or ended meeting and all of its data (FR-048, ADR 043).
  'meetings.delete': ['leader'],
  'members.remove': ['leader'],
  'tasks.read': everyRole,
  'tasks.manage': projectManagers,
  'chat.use': everyRole,
  'meetings.join': everyRole,
  'recordings.writeOwn': everyRole,
  'presence.reportOwn': everyRole,
  'processing.read': everyRole,
  'transcripts.read': everyRole,
  'summaries.read': everyRole,
  'reviews.read': projectManagers,
  'reviews.write': projectManagers,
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

/**
 * What an archived project still allows (FEAT-11, ADR 043). Its Leader reads
 * its history, reopens it or deletes it. Everyone else is refused, except that
 * a recording already made still uploads, so no audio is lost to the archive.
 * Some writes are gated by a read capability (a task's status, Finalize &
 * process), so a request is judged by whether it reads, not by its capability.
 */
export function allowedWhileArchived(
  role: ProjectRoleKey,
  capability: Capability,
  reading: boolean,
): boolean {
  if (capability === 'recordings.writeOwn') return true;
  if (role !== 'leader') return false;
  return (
    reading ||
    capability === 'project.archive' ||
    capability === 'project.delete'
  );
}

export function isProjectRole(value: unknown): value is ProjectRoleKey {
  return (
    typeof value === 'string' &&
    (projectRoles as readonly string[]).includes(value)
  );
}
