import type {
  ApprovedProjectItem,
  ExtractionTypeKey,
  RejectedProjectItem,
} from '@tracemate/contracts';
import { useCallback, type ReactNode } from 'react';
import type { DesktopResult } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { inLanguage, type ReadingLanguage } from '../language/reading-language';
import { textDirection } from '../language/text-direction';
import { ReadingLanguageSwitch } from '../language/ReadingLanguageSwitch';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { runProjectRequest } from '../projects/project-requests';
import { readAll } from '../projects/read-all';
import { useProjectList } from '../projects/useProjectList';
import { useRealtime } from '../realtime/useRealtime';
import { formatChangeTime } from '../tasks/task-model';
import { Badge, EmptyState } from '../ui';
import { ItemEvidence, MeetingItems, SectionIntro } from './ItemParts';
import { groupByMeeting, severityOf, typeLabels } from './review-model';

type Entry = ApprovedProjectItem | RejectedProjectItem;
type Page<T> = { items: T[]; nextCursor: string | null };

const identify = (entry: Entry) => entry.item.id;

interface SectionProps {
  controller: AuthController;
  projectId: string;
  reading: ReadingLanguage;
}

/** Approved items of some types, for every project member (FR-017). */
export function ApprovedItems({
  controller,
  projectId,
  reading,
  types,
  label,
  description,
  emptyTitle,
}: SectionProps & {
  /** Stable between renders: a new array reads the list again. */
  types: ExtractionTypeKey[];
  label: 'decisions and questions' | 'issues';
  description: string;
  emptyTitle: string;
}) {
  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) =>
        bridge.listApprovedItems(projectId, { types, cursor }),
      ),
    [controller, projectId, types],
  );
  return (
    <DecidedList
      projectId={projectId}
      reading={reading}
      read={read}
      label={label}
      description={description}
      empty={
        <EmptyState
          title={emptyTitle}
          description="They appear here once a reviewer approves them."
        />
      }
      footer={(entry) => <Decision verb="Approved" decision={entry.decision} />}
    />
  );
}

/** Rejected suggestions with who, when and why, for reviewers (FR-015). */
export function RejectedItems({
  controller,
  projectId,
  reading,
}: SectionProps) {
  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) =>
        bridge.listRejectedItems(projectId, cursor),
      ),
    [controller, projectId],
  );
  return (
    <DecidedList
      projectId={projectId}
      reading={reading}
      read={read}
      label="rejected items"
      description="Suggestions a reviewer rejected. They stay here as a record and are not used anywhere else."
      empty={
        <EmptyState
          title="No rejected items"
          description="A suggestion rejected in the Review Queue is kept here with its reason."
        />
      }
      footer={({ decision }) => (
        <>
          <p className="insights-reason">
            {decision?.reason ? (
              <>
                Reason: <bdi dir="auto">{decision.reason}</bdi>
              </>
            ) : (
              'No reason was given.'
            )}
          </p>
          <Decision verb="Rejected" decision={decision} />
        </>
      )}
    />
  );
}

function DecidedList<T extends Entry>({
  projectId,
  reading,
  read,
  label,
  description,
  empty,
  footer,
}: {
  projectId: string;
  reading: ReadingLanguage;
  read: (cursor: string | null) => Promise<DesktopResult<Page<T>>>;
  label: 'decisions and questions' | 'issues' | 'rejected items';
  description: string;
  empty: ReactNode;
  footer: (entry: T) => ReactNode;
}) {
  const readList = useCallback(() => readAll(read), [read]);
  const list = useProjectList(readList, identify);
  // A review, or a meeting that was deleted, changes what is listed.
  useRealtime(['reviews', 'meetings'], { projectId }, list.reload);
  const entries = list.page?.items ?? [];

  return (
    <>
      <SectionIntro
        description={description}
        refreshing={list.pending === 'refresh'}
        onRefresh={() => list.load('refresh')}
      />
      <ReadingLanguageSwitch
        reading={reading}
        titled={entries.map((entry) => entry.item)}
      />
      <ProjectListFeedback
        label={label}
        loaded={!!list.page}
        pending={list.pending}
        failure={list.failure}
        onLoad={list.load}
      >
        {list.page && entries.length === 0 && empty}
        {groupByMeeting(entries).map((group) => (
          <MeetingItems key={group.meetingId} group={group}>
            {group.entries.map((entry) => {
              const { evidence } = entry;
              const item = inLanguage<Entry['item']>(
                entry.item,
                reading.language,
              );
              const severity =
                item.typeKey === 'problem' ? severityOf(item) : null;
              return (
                <li key={item.id} className="review-card">
                  <p className="task-badges">
                    <Badge>{typeLabels[item.typeKey]}</Badge>
                  </p>
                  <h3 className="review-title" dir={textDirection(item.title)}>
                    {item.title}
                  </h3>
                  {severity && (
                    <p className="task-meta">
                      Severity: <bdi dir="auto">{severity}</bdi>
                    </p>
                  )}
                  {item.evidenceSegmentIds.length > 0 && (
                    <ItemEvidence item={item} evidence={evidence} />
                  )}
                  {footer(entry)}
                </li>
              );
            })}
          </MeetingItems>
        ))}
      </ProjectListFeedback>
    </>
  );
}

function Decision({
  verb,
  decision,
}: {
  verb: 'Approved' | 'Rejected';
  decision: { reviewerName: string; recordedAt: string } | null;
}) {
  return (
    decision && (
      <p className="task-meta">
        {verb} by <bdi dir="auto">{decision.reviewerName}</bdi> ·{' '}
        <time dateTime={decision.recordedAt}>
          {formatChangeTime(decision.recordedAt)}
        </time>
      </p>
    )
  );
}
