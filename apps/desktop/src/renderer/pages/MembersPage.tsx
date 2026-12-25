import type {
  AccountUser,
  ProjectMember,
  ProjectRoleKey,
} from '@tracemate/contracts';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import type { DesktopError, DesktopResult, ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { roleLabels } from '../meetings/labels';
import {
  assignableRoles,
  formatProjectDate,
  normalizeMemberEmail,
  submissionKey,
  validateMemberEmail,
} from '../projects/project-fields';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import {
  deniesProjectAccess,
  runProjectRequest,
} from '../projects/project-requests';
import { useProjectList } from '../projects/useProjectList';
import { useRealtime } from '../realtime/useRealtime';
import { PageStrip } from '../shell/PageStrip';
import {
  Button,
  Dialog,
  EmptyState,
  FormField,
  Icon,
  Input,
  PageHeader,
  Select,
  StatusIndicator,
} from '../ui';

type Operation = { type: 'add' } | { type: 'edit'; member: ProjectMember };
const identify = (member: ProjectMember) => member.userId;
const unnamedMember = 'Unnamed member';

/** The visible name. The account ID stays internal and is never shown. */
export function memberName(member: Pick<ProjectMember, 'displayName'>) {
  return member.displayName.trim() || unnamedMember;
}

const nameKey = (member: ProjectMember) =>
  memberName(member).normalize('NFC').toLocaleLowerCase();

/** Names that more than one member shares, so the roster can tell them apart. */
export function sharedNames(members: readonly ProjectMember[]) {
  const counts = new Map<string, number>();
  for (const member of members) {
    const key = nameKey(member);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, n]) => n > 1).map(([key]) => key));
}

/** A label that stays distinct when two members share a display name. */
function memberLabel(member: ProjectMember, shared: ReadonlySet<string>) {
  const name = memberName(member);
  return shared.has(nameKey(member))
    ? `${name}, ${roleLabels[member.roleKey]}, joined ${formatProjectDate(member.joinedAt)}`
    : name;
}

export function MembersPage({
  controller,
  summary,
  user,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  user: AccountUser;
}) {
  const projectId = summary.project.id;
  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) =>
        bridge.listProjectMembers(projectId, cursor),
      ),
    [controller, projectId],
  );
  const { page, pending, failure, load, reload, discard } = useProjectList(
    read,
    identify,
  );
  // Someone added to the project or given another role appears at once, on
  // every device that has this page open (ADR 038).
  useRealtime(['members'], { projectId }, reload);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [removing, setRemoving] = useState<ProjectMember | null>(null);
  const [success, setSuccess] = useState<string>();
  const addAttempt = useRef<{ body: string; key: string } | null>(null);
  // An archived project is read-only (FR-050): its members stay as they are.
  const editable = summary.project.archivedAt === null;
  const manage = summary.role === 'leader' && !!page && editable;
  const invite =
    (summary.role === 'leader' || summary.role === 'co_leader') &&
    !!page &&
    editable;
  const roleOrder = { leader: 0, co_leader: 1, member: 2 };
  const members = page?.items.toSorted(
    (a, b) => roleOrder[a.roleKey] - roleOrder[b.roleKey],
  );
  const shared = sharedNames(page?.items ?? []);

  function openOperation(next: Operation) {
    setSuccess(undefined);
    setOperation(next);
  }

  return (
    <>
      <PageHeader
        id="members-title"
        title="Members"
        description="See who has access to this project."
        actions={
          <>
            <Button
              variant="ghost"
              icon="refresh"
              loading={pending === 'refresh'}
              disabled={pending === 'more'}
              onClick={() => load('refresh')}
            >
              Refresh
            </Button>
            {invite && (
              <Button
                variant="primary"
                icon="plus"
                disabled={!!pending}
                onClick={() => openOperation({ type: 'add' })}
              >
                Add member
              </Button>
            )}
          </>
        }
      />
      <PageStrip
        actions={[
          ...(invite
            ? [
                {
                  icon: 'plus' as const,
                  label: 'Add member',
                  primary: true,
                  disabled: !!pending,
                  onSelect: () => openOperation({ type: 'add' }),
                },
              ]
            : []),
          {
            icon: 'refresh',
            label: 'Refresh',
            loading: pending === 'refresh',
            disabled: pending === 'more',
            onSelect: () => load('refresh'),
          },
        ]}
      />
      <section className="project-section" aria-labelledby="members-title">
        <ProjectListFeedback
          label="members"
          loaded={!!page}
          pending={pending}
          failure={failure}
          onLoad={load}
          nextCursor={page?.nextCursor}
        >
          {success && page && (
            <StatusIndicator tone="success" announce>
              {success}
            </StatusIndicator>
          )}
          {members?.length === 0 && (
            <EmptyState title="No memberships to show" />
          )}
          {!!members?.length && (
            <ul className="project-rows" data-manage={manage}>
              {members.map((member) => {
                const own = member.userId === user.id;
                return (
                  <li key={member.userId} className="project-member-row">
                    <span className="project-glyph">
                      <Icon name="user" />
                    </span>
                    <div className="project-identity">
                      {own ? (
                        <>
                          <strong>
                            <bdi dir="auto">{user.displayName}</bdi>{' '}
                            <span className="project-self">(you)</span>
                          </strong>
                          <bdi dir="auto" className="project-account-value">
                            {user.email}
                          </bdi>
                        </>
                      ) : (
                        <>
                          <strong className="project-member-name">
                            <bdi dir="auto">{memberName(member)}</bdi>
                          </strong>
                          {shared.has(nameKey(member)) && (
                            <span className="project-account-value">
                              Another member has the same name
                            </span>
                          )}
                        </>
                      )}
                      <time dateTime={member.joinedAt}>
                        Joined {formatProjectDate(member.joinedAt)}
                      </time>
                    </div>
                    <span className="project-role">
                      {roleLabels[member.roleKey]}
                    </span>
                    {manage && member.roleKey !== 'leader' && !own && (
                      <div className="project-row-actions">
                        <Button
                          disabled={!!pending}
                          onClick={() =>
                            openOperation({ type: 'edit', member })
                          }
                          aria-label={`Change role for ${memberLabel(member, shared)}`}
                        >
                          Change role
                        </Button>
                        <Button
                          disabled={!!pending}
                          onClick={() => setRemoving(member)}
                          aria-label={`Remove ${memberLabel(member, shared)}`}
                        >
                          Remove
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </ProjectListFeedback>
      </section>
      {manage && removing && (
        <RemoveMemberDialog
          key={removing.userId}
          label={memberLabel(removing, shared)}
          onDismiss={() => setRemoving(null)}
          remove={() =>
            runProjectRequest(controller, (bridge) =>
              bridge.removeProjectMember(projectId, removing.userId),
            )
          }
          onRemoved={() => {
            setRemoving(null);
            setSuccess('Member removed.');
            reload();
            document.getElementById('members-title')?.focus();
          }}
        />
      )}
      {operation && (operation.type === 'add' ? invite : manage) && (
        <MemberDialog
          operation={operation}
          editingLabel={
            operation.type === 'edit'
              ? memberLabel(operation.member, shared)
              : undefined
          }
          addKey={(body) => {
            addAttempt.current = submissionKey(addAttempt.current, body);
            return addAttempt.current.key;
          }}
          resetAddKey={() => {
            addAttempt.current = null;
          }}
          controller={controller}
          projectId={projectId}
          onDismiss={() => setOperation(null)}
          onSuccess={(member) => {
            reload();
            setSuccess(
              operation.type === 'add'
                ? 'Member added.'
                : member.roleKey === 'leader'
                  ? 'Leadership transferred.'
                  : 'Role updated.',
            );
            setOperation(null);
          }}
          onAccessLost={(error) => {
            discard(error);
            setOperation(null);
          }}
        />
      )}
    </>
  );
}

function MemberDialog({
  operation,
  editingLabel,
  projectId,
  controller,
  addKey,
  resetAddKey,
  onDismiss,
  onSuccess,
  onAccessLost,
}: {
  operation: Operation;
  editingLabel?: string;
  projectId: string;
  controller: AuthController;
  addKey: (body: string) => string;
  resetAddKey: () => void;
  onDismiss: () => void;
  onSuccess: (member: ProjectMember) => void;
  onAccessLost: (error: DesktopError) => void;
}) {
  const editing = operation.type === 'edit' ? operation.member : null;
  const initialRole = editing?.roleKey ?? 'member';
  const emailInput = useRef<HTMLInputElement>(null);
  const roleInput = useRef<HTMLSelectElement>(null);
  const sending = useRef(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<ProjectRoleKey>(initialRole);
  const [emailError, setEmailError] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || (editing && role === initialRole)) return;
    setError(undefined);
    const normalized = normalizeMemberEmail(email);
    const problem = editing ? undefined : validateMemberEmail(normalized);
    setEmailError(problem);
    if (problem) {
      emailInput.current?.focus();
      return;
    }
    const requestId = editing ? '' : addKey(normalized);
    sending.current = true;
    setSaving(true);
    const result = await runProjectRequest(controller, (bridge) =>
      editing
        ? bridge.updateProjectMemberRole(projectId, editing.userId, role)
        : bridge.addProjectMember(projectId, {
            email: normalized,
            requestId,
          }),
    );
    sending.current = false;
    setSaving(false);
    if (result.ok) {
      if (!editing) resetAddKey();
      onSuccess(result.value);
      return;
    }

    const failure = result.error;
    if (deniesProjectAccess(failure)) {
      onAccessLost(failure);
    } else if (!editing && failure.code === 'account_not_found') {
      setEmailError(
        'No registered account has this email. Check the address or ask the person to create an account.',
      );
      emailInput.current?.focus();
    } else if (!editing && failure.code === 'already_member') {
      setEmailError('This account is already a member of the project.');
      emailInput.current?.focus();
    } else {
      if (failure.code === 'idempotency_key_conflict') resetAddKey();
      setError(failure.message);
    }
  }

  return (
    <Dialog
      open
      title={editing ? 'Change role' : 'Add member'}
      description={
        editing ? (
          <>
            Choose a new role for{' '}
            <bdi className="project-member-name" dir="auto">
              {editingLabel ?? memberName(editing)}
            </bdi>
            .
          </>
        ) : (
          'Enter the email address the person used to register with TraceMate.'
        )
      }
      initialFocus={editing ? roleInput : emailInput}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => void save(event)}
      >
        {!editing && (
          <FormField
            label="Registered email"
            error={emailError && <span role="alert">{emailError}</span>}
            required
          >
            {(field) => (
              <Input
                {...field}
                ref={emailInput}
                name="email"
                type="email"
                dir="ltr"
                autoComplete="off"
                spellCheck={false}
                readOnly={saving}
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setEmailError(undefined);
                  setError(undefined);
                }}
              />
            )}
          </FormField>
        )}
        {editing && (
          <FormField label="Role" required>
            {(field) => (
              <Select
                {...field}
                ref={roleInput}
                name="role"
                disabled={saving}
                value={role}
                onChange={(event) => {
                  const next = assignableRoles.find(
                    (role) => role === event.target.value,
                  );
                  if (next) setRole(next);
                  setError(undefined);
                }}
              >
                {assignableRoles.map((role) => (
                  <option key={role} value={role}>
                    {roleLabels[role]}
                  </option>
                ))}
              </Select>
            )}
          </FormField>
        )}
        {editing && role === 'leader' && (
          <p>You will become a Member when you transfer leadership.</p>
        )}
        {error && (
          <p className="tm-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="project-form-actions">
          <Button disabled={saving} onClick={onDismiss}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={saving}
            disabled={!!editing && role === initialRole}
          >
            {editing
              ? saving
                ? 'Saving…'
                : role === 'leader'
                  ? 'Transfer leadership'
                  : 'Save role'
              : saving
                ? 'Adding…'
                : 'Add member'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RemoveMemberDialog({
  label,
  remove,
  onDismiss,
  onRemoved,
}: {
  label: string;
  remove: () => Promise<DesktopResult<null>>;
  onDismiss: () => void;
  onRemoved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  async function confirm() {
    if (saving) return;
    setSaving(true);
    setError(undefined);
    const result = await remove();
    setSaving(false);
    if (result.ok) onRemoved();
    else setError(result.error.message);
  }

  return (
    <Dialog
      open
      title="Remove project member"
      description={
        <>
          <bdi>{label}</bdi> will lose access to this project. Their meeting and
          recording history stays with the project.
        </>
      }
      onDismiss={() => {
        if (!saving) onDismiss();
      }}
    >
      {error && (
        <p role="alert" className="tm-field-error">
          {error}
        </p>
      )}
      <div className="project-form-actions">
        <Button onClick={onDismiss} disabled={saving}>
          Cancel
        </Button>
        <Button
          variant="danger"
          loading={saving}
          onClick={() => void confirm()}
        >
          Remove member
        </Button>
      </div>
    </Dialog>
  );
}
