import type {
  AccountUser,
  Meeting,
  ProjectMember,
  Task,
} from '@tracemate/contracts';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { DesktopError, ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { useCompanionAnchor, useCompanionMoments } from '../companion';
import { inLanguage, useReadingLanguage } from '../language/reading-language';
import { textDirection } from '../language/text-direction';
import { ReadingLanguageSwitch } from '../language/ReadingLanguageSwitch';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { readAll } from '../projects/read-all';
import { runProjectRequest } from '../projects/project-requests';
import { useProjectList } from '../projects/useProjectList';
import { useRealtime } from '../realtime/useRealtime';
import {
  StatusDialog,
  TaskDetailsDialog,
  TaskFormDialog,
  type TaskOutcome,
} from '../tasks/TaskDialogs';
import {
  allowedStatuses,
  formatDeadline,
  groupByStatus,
  isOwnTask,
  managesTasks,
  memberNames,
  ownerName,
  priorityLabels,
  statusLabels,
  taskStatuses,
  type MemberNames,
} from '../tasks/task-model';
import { useTaskDrag, useTaskMoves } from '../tasks/useTaskMoves';
import { PageStrip } from '../shell/PageStrip';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  PageHeader,
  StatusIndicator,
} from '../ui';
import '../tasks/tasks.css';

const taskAnchor = (id: string) => `card:task:${id}`;

type Open =
  | { type: 'new' }
  | { type: 'edit'; task: Task }
  | { type: 'status'; task: Task }
  | { type: 'details'; task: Task };

const staleText =
  'This task changed. TraceMate refreshed it. Check it and try again.';
const statusButtonId = (taskId: string) => `task-status-${taskId}`;

const identifyTask = (task: Task) => task.id;
const identifyMember = (member: ProjectMember) => member.userId;
const identifyMeeting = (meeting: Meeting) => meeting.id;

export function TasksPage({
  controller,
  summary,
  user,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  user: AccountUser;
}) {
  const projectId = summary.project.id;
  // An archived project is read-only (FR-050): no task is made or changed.
  const archived = summary.project.archivedAt !== null;
  const manager = managesTasks(summary.role) && !archived;
  const [mine, setMine] = useState(false);
  const [showCancelled, setShowCancelled] = useState(false);
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState<{
    tone: 'success' | 'warning';
    text: ReactNode;
  } | null>(null);

  const reading = useReadingLanguage(
    controller,
    summary.project.aiSettings.summaryLanguage,
  );
  const { language } = reading;

  const readTasks = useCallback(
    () =>
      readAll((cursor) =>
        runProjectRequest(controller, (bridge) =>
          bridge.listTasks(projectId, {
            mine,
            includeCancelled: showCancelled,
            cursor,
          }),
        ),
      ),
    [controller, projectId, mine, showCancelled],
  );
  const tasks = useProjectList(readTasks, identifyTask);

  const readMembers = useCallback(
    () =>
      readAll((cursor) =>
        runProjectRequest(controller, (bridge) =>
          bridge.listProjectMembers(projectId, cursor),
        ),
      ),
    [controller, projectId],
  );
  const members = useProjectList(readMembers, identifyMember);

  const readMeetings = useCallback(
    () =>
      readAll((cursor) =>
        runProjectRequest(controller, (bridge) =>
          bridge.listMeetings(projectId, cursor),
        ),
      ),
    [controller, projectId],
  );
  const meetings = useProjectList(readMeetings, identifyMeeting);

  // A task created or moved on another device appears at once (ADR 038).
  useRealtime(['tasks'], { projectId }, tasks.reload);
  useRealtime(['members'], { projectId }, members.reload);
  useRealtime(['meetings'], { projectId }, meetings.reload);

  const names = useMemo(
    () => memberNames(members.page?.items ?? []),
    [members.page],
  );
  const meetingTitles = useMemo(
    () =>
      new Map(
        (meetings.page?.items ?? []).map((meeting) => [
          meeting.id.toLowerCase(),
          meeting.title,
        ]),
      ),
    [meetings.page],
  );
  // BLIP celebrates beside the card of a task that this person finished.
  const announce = useCompanionMoments();
  function celebrate(task: Task) {
    // The list still holds the task as it was before this change.
    const before = tasks.page?.items.find(({ id }) => id === task.id)?.status;
    if (task.status === 'done' && before && before !== 'done')
      announce({ type: 'task-completed', anchor: taskAnchor(task.id) });
  }
  const moves = useTaskMoves(controller, {
    onSaved(task) {
      tasks.reload();
      celebrate(task);
      setNotice({
        tone: 'success',
        text: (
          <>
            Moved “
            <bdi dir={textDirection(inLanguage(task, language).title)}>
              {inLanguage(task, language).title}
            </bdi>
            ” to {statusLabels[task.status]}.
          </>
        ),
      });
    },
    onStale() {
      tasks.reload();
      setNotice({ tone: 'warning', text: staleText });
    },
    onAccessLost: (error) => tasks.discard(error),
    onFailed(task, message) {
      // The server may have the change although its answer was lost.
      tasks.reload();
      setNotice({
        tone: 'warning',
        text: (
          <>
            “
            <bdi dir={textDirection(inLanguage(task, language).title)}>
              {inLanguage(task, language).title}
            </bdi>
            ” was not moved. {message}
          </>
        ),
      });
    },
  });
  const { current } = moves;
  const board = useMemo(
    () =>
      (tasks.page?.items ?? []).map((task) =>
        inLanguage(current(task), language),
      ),
    [tasks.page, current, language],
  );
  const groups = useMemo(() => groupByStatus(board), [board]);
  const allowedFor = (task: Task) =>
    archived || moves.saving.has(task.id)
      ? []
      : allowedStatuses(task, summary.role, user.id);

  const drag = useTaskDrag();
  const targets = drag.dragged
    ? allowedFor(drag.dragged).filter(
        (status) => status !== drag.dragged!.status,
      )
    : [];

  // The Change status button a dialog was opened from is in another column
  // once the task moved, so focus follows the task there.
  const follow = useRef<string | null>(null);
  useEffect(() => {
    if (open || !follow.current) return;
    document.getElementById(statusButtonId(follow.current))?.focus();
    follow.current = null;
  }, [open]);
  const shownStatuses = taskStatuses.filter(
    (status) => status !== 'cancelled' || showCancelled,
  );
  const total = tasks.page?.items.length ?? 0;

  function close() {
    setOpen(null);
  }

  const outcome: TaskOutcome = {
    onSaved(task) {
      tasks.upsert(task);
      tasks.reload();
      if (open?.type === 'status') follow.current = task.id;
      celebrate(task);
      setNotice({
        tone: 'success',
        text:
          open?.type === 'new'
            ? 'Task created.'
            : open?.type === 'status'
              ? `Moved to ${statusLabels[task.status]}.`
              : 'Task saved.',
      });
      close();
    },
    onStale() {
      tasks.reload();
      setNotice({ tone: 'warning', text: staleText });
      close();
    },
    onAccessLost(error) {
      tasks.discard(error);
      close();
    },
  };

  // Stable, so the details dialog does not read its history again on every
  // render of the page.
  const discardTasks = useRef(tasks.discard);
  discardTasks.current = tasks.discard;
  const accessLost = useCallback((error: DesktopError) => {
    discardTasks.current(error);
    setOpen(null);
  }, []);

  function openNew(): void {
    setNotice(null);
    setOpen({ type: 'new' });
  }

  const card = (task: Task) => (
    <TaskCard
      key={task.id}
      task={task}
      names={names}
      movable={allowedFor(task).length > 0}
      saving={moves.saving.has(task.id)}
      dragged={drag.dragged?.id === task.id}
      own={isOwnTask(task, user.id)}
      onDragStart={() => {
        setNotice(null);
        drag.start(task);
      }}
      onDragEnd={drag.end}
      onOpen={() => setOpen({ type: 'details', task })}
      onStatus={() => {
        setNotice(null);
        setOpen({ type: 'status', task });
      }}
    />
  );

  return (
    <>
      <PageHeader
        id="tasks-title"
        title="Tasks"
        description={
          manager
            ? 'Every task in this project. You can create, change and cancel any of them. Drag a card to another column to move it, or use Change status.'
            : archived
              ? 'Every task in this project.'
              : 'Every task in this project. Drag your own tasks to another column to move them, or use Change status.'
        }
        actions={
          <>
            <Button
              variant="ghost"
              icon="refresh"
              loading={tasks.pending === 'refresh'}
              onClick={() => tasks.load('refresh')}
            >
              Refresh
            </Button>
            {manager && (
              <Button
                variant="primary"
                icon="plus"
                disabled={!members.page}
                onClick={openNew}
              >
                New task
              </Button>
            )}
          </>
        }
      />
      <PageStrip
        actions={[
          ...(manager
            ? [
                {
                  icon: 'plus' as const,
                  label: 'New task',
                  primary: true,
                  disabled: !members.page,
                  onSelect: openNew,
                },
              ]
            : []),
          {
            icon: 'refresh',
            label: 'Refresh',
            loading: tasks.pending === 'refresh',
            onSelect: () => tasks.load('refresh'),
          },
        ]}
      />
      <div className="task-toolbar">
        <div className="task-filters">
          <Checkbox
            checked={mine}
            onChange={(event) => setMine(event.target.checked)}
          >
            My tasks
          </Checkbox>
          <Checkbox
            checked={showCancelled}
            onChange={(event) => setShowCancelled(event.target.checked)}
          >
            Show cancelled
          </Checkbox>
        </div>
        <ReadingLanguageSwitch reading={reading} titled={board} />
      </div>
      <section className="project-section" aria-labelledby="tasks-title">
        {notice && (
          <StatusIndicator tone={notice.tone} announce>
            {notice.text}
          </StatusIndicator>
        )}
        <ProjectListFeedback
          label="tasks"
          loaded={!!tasks.page}
          pending={tasks.pending}
          failure={tasks.failure}
          onLoad={tasks.load}
        >
          {tasks.page && total === 0 && (
            <EmptyState
              title={mine ? 'No tasks are assigned to you' : 'No tasks yet'}
              description={
                manager
                  ? 'Create a task, or approve a suggested one from a meeting.'
                  : 'Tasks appear here when the Leader or a Co-Leader creates or approves one.'
              }
            />
          )}
          {tasks.page && total > 0 && (
            <div className="task-board" data-columns={shownStatuses.length}>
              {shownStatuses.map((status) => {
                const list = groups.get(status) ?? [];
                return (
                  <section
                    key={status}
                    className="task-column"
                    aria-labelledby={`task-column-${status}`}
                    data-drop={
                      targets.includes(status)
                        ? drag.over === status
                          ? 'over'
                          : 'allowed'
                        : undefined
                    }
                    onDragOver={(event) => {
                      if (!targets.includes(status)) return;
                      // Accepts the drop. Any other column refuses it.
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      drag.setOver(status);
                    }}
                    onDragLeave={(event) => {
                      if (
                        drag.over === status &&
                        !event.currentTarget.contains(
                          event.relatedTarget as Node | null,
                        )
                      )
                        drag.setOver(null);
                    }}
                    onDrop={(event) => {
                      const task = drag.dragged;
                      if (!task || !targets.includes(status)) return;
                      event.preventDefault();
                      drag.end();
                      void moves.move(task, status);
                    }}
                  >
                    <h2
                      id={`task-column-${status}`}
                      className="task-column-title"
                    >
                      {statusLabels[status]}{' '}
                      <span className="task-count">{list.length}</span>
                    </h2>
                    {list.length ? (
                      <ul className="task-cards">{list.map(card)}</ul>
                    ) : (
                      <p className="task-meta">No tasks</p>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </ProjectListFeedback>
      </section>
      {open?.type === 'new' && manager && (
        <TaskFormDialog
          task={null}
          projectId={projectId}
          members={members.page?.items ?? []}
          controller={controller}
          outcome={outcome}
          onDismiss={close}
        />
      )}
      {open?.type === 'edit' && manager && (
        <TaskFormDialog
          key={`${open.task.id}:${open.task.revision}`}
          task={open.task}
          projectId={projectId}
          members={members.page?.items ?? []}
          controller={controller}
          outcome={outcome}
          onDismiss={close}
        />
      )}
      {open?.type === 'status' && (
        <StatusDialog
          key={`${open.task.id}:${open.task.revision}`}
          task={open.task}
          allowed={allowedStatuses(open.task, summary.role, user.id)}
          controller={controller}
          outcome={outcome}
          onDismiss={close}
        />
      )}
      {open?.type === 'details' && (
        <TaskDetailsDialog
          task={board.find((task) => task.id === open.task.id) ?? open.task}
          names={names}
          meetingTitle={
            open.task.sourceMeetingId
              ? (meetingTitles.get(open.task.sourceMeetingId.toLowerCase()) ??
                null)
              : null
          }
          controller={controller}
          canEdit={manager}
          onEdit={() => setOpen({ type: 'edit', task: open.task })}
          onAccessLost={accessLost}
          onDismiss={close}
        />
      )}
    </>
  );
}

function TaskCard({
  task,
  names,
  movable,
  saving,
  dragged,
  own,
  onDragStart,
  onDragEnd,
  onOpen,
  onStatus,
}: {
  task: Task;
  names: MemberNames;
  /** The person may change its status, by dragging it or with the button. */
  movable: boolean;
  /** A move is on its way to the server. */
  saving: boolean;
  dragged: boolean;
  own: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onOpen: () => void;
  onStatus: () => void;
}) {
  const companionAnchor = useCompanionAnchor(taskAnchor(task.id));
  return (
    <li
      ref={companionAnchor}
      className="task-card"
      data-overdue={task.overdue || undefined}
      data-dragged={dragged || undefined}
      aria-busy={saving || undefined}
      draggable={movable}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        // Only this board can read the drag, so nothing else takes the drop.
        event.dataTransfer.setData('application/x-tracemate-task', task.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
    >
      <div className="task-card-main">
        <button
          type="button"
          className="task-title"
          dir={textDirection(task.title)}
          onClick={onOpen}
        >
          {task.title}
        </button>
        <p className="task-meta">
          <bdi dir="auto">{ownerName(task.assigneeId, names)}</bdi>
          {own && ' (you)'}
          {task.dueAt && (
            <>
              {' · Due '}
              <time dateTime={task.dueAt}>{formatDeadline(task.dueAt)}</time>
            </>
          )}
          {task.priority && ` · ${priorityLabels[task.priority]} priority`}
        </p>
        {(task.overdue || task.sourceItemId) && (
          <p className="task-badges">
            {task.overdue && <Badge tone="danger">Overdue</Badge>}
            {task.sourceItemId && <Badge>From a meeting</Badge>}
          </p>
        )}
      </div>
      {(movable || saving) && (
        <Button
          id={statusButtonId(task.id)}
          disabled={saving}
          className="task-status-button"
          onClick={onStatus}
          aria-label={`Change status of ${task.title}, now ${statusLabels[task.status]}`}
        >
          Change status
        </Button>
      )}
    </li>
  );
}
