import type {
  ExtractedItem,
  ProjectMember,
  ReviewQueueItem,
  ReviewResult,
  Task,
} from '@tracemate/contracts';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { DesktopError, ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { formatOffset, offsetDuration } from '../meetings/results-model';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { runProjectRequest } from '../projects/project-requests';
import { readAll } from '../projects/read-all';
import { useProjectList } from '../projects/useProjectList';
import { useRealtime } from '../realtime/useRealtime';
import {
  DuplicateDialog,
  StatusDialog,
  EditSuggestionDialog,
  RejectDialog,
  useReviewSubmission,
  type ReviewOutcome,
} from '../review/ReviewDialogs';
import {
  approvalDeadline,
  canApprove,
  formatDay,
  groupByMeeting,
  severityOf,
  taskSuggestion,
  typeLabels,
  warningLabels,
} from '../review/review-model';
import {
  formatDeadline,
  memberNames,
  ownerName,
  priorityLabels,
  statusLabels,
  type MemberNames,
} from '../tasks/task-model';
import { PageStrip } from '../shell/PageStrip';
import { Badge, Button, EmptyState, PageHeader, StatusIndicator } from '../ui';
import '../tasks/tasks.css';
import '../review/review.css';

type Open =
  | { type: 'edit'; item: ExtractedItem }
  | { type: 'reject'; item: ExtractedItem }
  | { type: 'duplicate'; item: ExtractedItem }
  | { type: 'status'; item: ExtractedItem };

type Notice = {
  tone: 'success' | 'warning';
  text: ReactNode;
  openTasks?: boolean;
};

const identifyEntry = (entry: ReviewQueueItem) => entry.item.id;
const identifyMember = (member: ProjectMember) => member.userId;
const identifyTask = (task: Task) => task.id;

function focusHeading() {
  document.getElementById('review-title')?.focus();
}

/**
 * The project's pending AI suggestions (FR-015). Nothing an AI proposed
 * becomes a task or an approved item until a reviewer approves it here.
 */
export function ReviewPage({
  controller,
  summary,
  onQueueChanged,
  onOpenTasks,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  /** The sidebar count reads the queue again. */
  onQueueChanged: () => void;
  onOpenTasks: () => void;
}) {
  const projectId = summary.project.id;
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  // Decided items leave the list at once, before the queue is read again.
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());

  const readQueue = useCallback(
    () =>
      readAll((cursor) =>
        runProjectRequest(controller, (bridge) =>
          bridge.listReviewQueue(projectId, cursor),
        ),
      ),
    [controller, projectId],
  );
  const queue = useProjectList(readQueue, identifyEntry);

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

  // Only to name the task a suggestion may repeat or update.
  const readTasks = useCallback(
    () =>
      readAll((cursor) =>
        runProjectRequest(controller, (bridge) =>
          bridge.listTasks(projectId, {
            mine: false,
            includeCancelled: true,
            cursor,
          }),
        ),
      ),
    [controller, projectId],
  );
  const tasks = useProjectList(readTasks, identifyTask);

  // Another reviewer's decision, or a newly processed meeting, shows at once.
  useRealtime(['reviews'], { projectId }, queue.reload);
  useRealtime(['members'], { projectId }, members.reload);
  useRealtime(['tasks'], { projectId }, tasks.reload);

  const names = useMemo(
    () => memberNames(members.page?.items ?? []),
    [members.page],
  );
  const tasksById = useMemo(
    () =>
      new Map(
        (tasks.page?.items ?? []).map((task) => [task.id.toLowerCase(), task]),
      ),
    [tasks.page],
  );
  const entries = (queue.page?.items ?? []).filter(
    (entry) => !decided.has(entry.item.id),
  );
  const groups = groupByMeeting(entries);

  function close() {
    setOpen(null);
  }

  function changed() {
    queue.reload();
    onQueueChanged();
  }

  const accessLost = (error: DesktopError) => {
    queue.discard(error);
    close();
  };

  const outcome: ReviewOutcome = {
    onDone(result: ReviewResult) {
      const { item, review, task } = result;
      close();
      if (review.action === 'edit') {
        const shown = queue.page?.items.find(
          (entry) => entry.item.id === item.id,
        );
        if (shown) queue.upsert({ ...shown, item });
        setNotice({ tone: 'success', text: 'Suggestion saved.' });
      } else {
        setDecided((previous) => new Set(previous).add(item.id));
        setNotice(
          review.action === 'reject'
            ? { tone: 'success', text: 'Suggestion rejected.' }
            : task && item.typeKey === 'progress'
              ? {
                  tone: 'success',
                  text: (
                    <>
                      Approved. “<bdi dir="auto">{task.title}</bdi>” is now{' '}
                      {statusLabels[task.status]}.
                    </>
                  ),
                  openTasks: true,
                }
              : task
                ? {
                    tone: 'success',
                    text:
                      task.sourceItemId?.toLowerCase() ===
                      item.id.toLowerCase() ? (
                        <>
                          Approved. “<bdi dir="auto">{task.title}</bdi>” is on
                          the Tasks page.
                        </>
                      ) : (
                        <>
                          Approved and added to “
                          <bdi dir="auto">{task.title}</bdi>”.
                        </>
                      ),
                    openTasks: true,
                  }
                : {
                    tone: 'success',
                    text: `Approved ${typeLabels[item.typeKey].toLowerCase()}.`,
                  },
        );
        focusHeading();
      }
      changed();
    },
    onStale(message) {
      close();
      setNotice({ tone: 'warning', text: message });
      changed();
    },
    onAccessLost: accessLost,
  };

  function refresh(): void {
    setDecided(new Set());
    queue.load('refresh');
  }

  return (
    <>
      <PageHeader
        id="review-title"
        title="Review"
        description="Suggestions from this project’s meetings. None becomes a task or an approved item until a reviewer approves it."
        actions={
          <Button
            variant="ghost"
            icon="refresh"
            loading={queue.pending === 'refresh'}
            onClick={refresh}
          >
            Refresh
          </Button>
        }
      />
      <PageStrip
        actions={[
          {
            icon: 'refresh',
            label: 'Refresh',
            loading: queue.pending === 'refresh',
            onSelect: refresh,
          },
          { icon: 'check', label: 'Open Tasks', onSelect: onOpenTasks },
        ]}
      />
      <section className="project-section" aria-labelledby="review-title">
        {notice && (
          <p className="review-notice">
            <StatusIndicator tone={notice.tone} announce>
              {notice.text}
            </StatusIndicator>
            {notice.openTasks && (
              <Button variant="ghost" onClick={onOpenTasks}>
                Open Tasks
              </Button>
            )}
          </p>
        )}
        <ProjectListFeedback
          label="suggestions"
          loaded={!!queue.page}
          pending={queue.pending}
          failure={queue.failure}
          onLoad={queue.load}
        >
          {queue.page && entries.length === 0 && (
            <EmptyState
              title="Nothing to review"
              description="New suggestions appear here after a meeting is processed."
            />
          )}
          {groups.map((group) => (
            <section
              key={group.meetingId}
              className="review-meeting"
              aria-labelledby={`review-meeting-${group.meetingId}`}
            >
              <h2
                id={`review-meeting-${group.meetingId}`}
                className="review-meeting-title"
              >
                <bdi dir="auto">{group.meetingTitle}</bdi>{' '}
                <span className="task-count">{group.entries.length}</span>
              </h2>
              <ul className="review-cards">
                {group.entries.map((entry) => (
                  <SuggestionCard
                    key={entry.item.id}
                    entry={entry}
                    names={names}
                    tasksById={tasksById}
                    controller={controller}
                    outcome={outcome}
                    onEdit={() => {
                      setNotice(null);
                      setOpen({ type: 'edit', item: entry.item });
                    }}
                    onReject={() => {
                      setNotice(null);
                      setOpen({ type: 'reject', item: entry.item });
                    }}
                    onDuplicate={() => {
                      setNotice(null);
                      setOpen({ type: 'duplicate', item: entry.item });
                    }}
                    onStatus={() => {
                      setNotice(null);
                      setOpen({ type: 'status', item: entry.item });
                    }}
                  />
                ))}
              </ul>
            </section>
          ))}
        </ProjectListFeedback>
      </section>
      {open?.type === 'edit' && (
        <EditSuggestionDialog
          key={`${open.item.id}:${open.item.revision}`}
          item={open.item}
          members={members.page?.items ?? []}
          controller={controller}
          outcome={outcome}
          onDismiss={close}
        />
      )}
      {open?.type === 'reject' && (
        <RejectDialog
          key={`${open.item.id}:${open.item.revision}`}
          item={open.item}
          controller={controller}
          outcome={outcome}
          onDismiss={close}
        />
      )}
      {open?.type === 'duplicate' && (
        <DuplicateDialog
          key={`${open.item.id}:${open.item.revision}`}
          item={open.item}
          taskTitle={
            open.item.duplicateOfTaskId
              ? (tasksById.get(open.item.duplicateOfTaskId.toLowerCase())
                  ?.title ?? null)
              : null
          }
          controller={controller}
          outcome={outcome}
          onDismiss={close}
        />
      )}
      {open?.type === 'status' && open.item.suggestedTaskStatus && (
        <StatusDialog
          key={`${open.item.id}:${open.item.revision}`}
          item={open.item}
          status={open.item.suggestedTaskStatus}
          task={progressTaskOf(open.item, tasksById)}
          controller={controller}
          outcome={outcome}
          onDismiss={close}
        />
      )}
    </>
  );
}

/** The task a progress report may update, when the board has loaded it. */
function progressTaskOf(
  item: ExtractedItem,
  tasksById: ReadonlyMap<string, Task>,
): Task | null {
  return item.progressOfTaskId
    ? (tasksById.get(item.progressOfTaskId.toLowerCase()) ?? null)
    : null;
}

function SuggestionCard({
  entry,
  names,
  tasksById,
  controller,
  outcome,
  onEdit,
  onReject,
  onDuplicate,
  onStatus,
}: {
  entry: ReviewQueueItem;
  names: MemberNames;
  tasksById: ReadonlyMap<string, Task>;
  controller: AuthController;
  outcome: ReviewOutcome;
  onEdit: () => void;
  onReject: () => void;
  onDuplicate: () => void;
  onStatus: () => void;
}) {
  const { item, evidence } = entry;
  const { send, saving, error } = useReviewSubmission(
    item,
    controller,
    outcome,
  );
  const isTask = item.typeKey === 'task';
  const task = isTask ? taskSuggestion(item) : null;
  const severity = item.typeKey === 'problem' ? severityOf(item) : null;
  const repeats = item.duplicateOfTaskId
    ? (tasksById.get(item.duplicateOfTaskId.toLowerCase())?.title ?? null)
    : null;
  const updates = progressTaskOf(item, tasksById);
  const hidden = item.evidenceSegmentIds.length - evidence.length;
  const approvable = canApprove(item);
  const hintId = `review-hint-${item.id}`;
  const titleId = `review-item-${item.id}`;

  return (
    <li className="review-card">
      <p className="task-badges">
        <Badge>{typeLabels[item.typeKey]}</Badge>
        {item.warnings.map((warning) => (
          <Badge key={warning} tone="warning">
            {warningLabels[warning]}
          </Badge>
        ))}
      </p>
      <h3 id={titleId} className="review-title" dir="auto">
        {item.title}
      </h3>
      {task && (
        <dl className="review-facts">
          <div>
            <dt>Owner</dt>
            <dd>
              <bdi dir="auto">{ownerName(task.assigneeId, names)}</bdi>
              {!task.assigneeId && task.ownerMention && (
                <span className="task-meta">
                  {' '}
                  (the meeting said “<bdi dir="auto">{task.ownerMention}</bdi>”)
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt>Deadline</dt>
            <dd>
              {task.dueAt ? (
                <time dateTime={task.dueAt}>{formatDeadline(task.dueAt)}</time>
              ) : task.suggestedDate ? (
                <>
                  <time dateTime={task.suggestedDate}>
                    {formatDay(task.suggestedDate)}
                  </time>{' '}
                  <span className="task-meta">
                    (from the meeting
                    {task.deadlineText && (
                      <>
                        , “<bdi dir="auto">{task.deadlineText}</bdi>”
                      </>
                    )}
                    )
                  </span>
                </>
              ) : (
                'None'
              )}
            </dd>
          </div>
          <div>
            <dt>Priority</dt>
            <dd>{task.priority ? priorityLabels[task.priority] : 'None'}</dd>
          </div>
        </dl>
      )}
      {task?.description && (
        <p className="task-description" dir="auto">
          {task.description}
        </p>
      )}
      {severity && (
        <p className="task-meta">
          Severity: <bdi dir="auto">{severity}</bdi>
        </p>
      )}
      {item.duplicateOfTaskId && (
        <p className="review-repeat">
          May repeat the task{' '}
          {repeats ? (
            <>
              “<bdi dir="auto">{repeats}</bdi>”
            </>
          ) : (
            'already on the board'
          )}
          .
        </p>
      )}
      {item.suggestedTaskStatus && (
        <p className="review-repeat">
          May change{' '}
          {updates ? (
            <>
              the task “<bdi dir="auto">{updates.title}</bdi>”
            </>
          ) : (
            'a task on the board'
          )}{' '}
          to {statusLabels[item.suggestedTaskStatus]}.
        </p>
      )}
      <div className="review-evidence">
        <p className="review-evidence-label">Evidence</p>
        {evidence.length > 0 && (
          <ol className="review-evidence-lines">
            {evidence.map((line) => (
              <li key={line.segmentId}>
                <span className="review-evidence-meta">
                  <time
                    className="review-time"
                    dateTime={offsetDuration(line.startMs)}
                  >
                    {formatOffset(line.startMs)}
                  </time>{' '}
                  <bdi dir="auto">{line.speakerName.trim() || 'Speaker'}</bdi>
                </span>
                <q className="review-evidence-text" dir="auto">
                  {line.text}
                </q>
              </li>
            ))}
          </ol>
        )}
        {hidden > 0 && (
          <p className="task-meta">
            {hidden === 1
              ? '1 cited line can’t be shown.'
              : `${hidden} cited lines can’t be shown.`}
          </p>
        )}
      </div>
      {error && (
        <p className="tm-field-error" role="alert">
          {error}
        </p>
      )}
      <div className="review-actions">
        <Button
          variant="primary"
          loading={saving}
          disabled={!approvable}
          aria-describedby={approvable ? titleId : `${titleId} ${hintId}`}
          onClick={() =>
            item.duplicateOfTaskId
              ? onDuplicate()
              : item.progressOfTaskId
                ? onStatus()
                : void send({
                    action: 'approve',
                    expectedRevision: item.revision,
                    ...approvalDeadline(item),
                  })
          }
        >
          {saving ? 'Approving…' : 'Approve'}
        </Button>
        <Button disabled={saving} aria-describedby={titleId} onClick={onEdit}>
          Edit
        </Button>
        <Button disabled={saving} aria-describedby={titleId} onClick={onReject}>
          Reject
        </Button>
        {!approvable && (
          <p id={hintId} className="task-meta">
            Choose evidence with Edit before approving.
          </p>
        )}
      </div>
    </li>
  );
}
