import type { ExtractionTypeKey } from '@tracemate/contracts';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { useReadingLanguage } from '../language/reading-language';
import { ApprovedItems, RejectedItems } from '../review/DecidedItems';
import { ReviewQueue } from '../review/ReviewQueue';
import type { useReviewAccess } from '../review/useReviewAccess';
import { PageHeader } from '../ui';
import '../tasks/tasks.css';
import '../review/review.css';

type Section = 'review' | 'decisions' | 'issues' | 'rejected';

const sections: { id: Section; label: string; reviewersOnly?: true }[] = [
  { id: 'review', label: 'Review Queue', reviewersOnly: true },
  { id: 'decisions', label: 'Decisions & Questions' },
  { id: 'issues', label: 'Issues' },
  { id: 'rejected', label: 'Rejected Items', reviewersOnly: true },
];

const decisionTypes: ExtractionTypeKey[] = [
  'decision',
  'agreement',
  'question',
];
const issueTypes: ExtractionTypeKey[] = ['problem'];

/**
 * What the project's meetings produced (FR-015, FR-017): the suggestions that
 * wait for a decision, what was approved, and what was rejected. Every member
 * reads the approved items. The Review Queue and Rejected Items are for the
 * project's reviewers, as on the server.
 */
export function InsightsPage({
  controller,
  summary,
  review,
  onOpenTasks,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  review: ReturnType<typeof useReviewAccess>;
  onOpenTasks: () => void;
}) {
  const projectId = summary.project.id;
  const reading = useReadingLanguage(
    controller,
    summary.project.aiSettings.summaryLanguage,
  );
  const [chosen, setChosen] = useState<Section>(
    review.shown ? 'review' : 'decisions',
  );
  const shown = sections.filter(
    (section) => review.shown || !section.reviewersOnly,
  );
  // A reviewer whose access ends stays on the page, with what every member sees.
  const active =
    shown.find((section) => section.id === chosen)?.id ?? 'decisions';
  const tabs = useRef(new Map<Section, HTMLButtonElement>());
  const panel = useRef<HTMLDivElement>(null);
  const prefix = useId();
  const tabId = (section: Section) => `${prefix}-tab-${section}`;
  const panelId = `${prefix}-panel`;

  function onKeyDown(event: KeyboardEvent) {
    const at = shown.findIndex((section) => section.id === active);
    const next = {
      ArrowRight: (at + 1) % shown.length,
      ArrowLeft: (at - 1 + shown.length) % shown.length,
      Home: 0,
      End: shown.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const { id } = shown[next]!;
    setChosen(id);
    tabs.current.get(id)?.focus();
  }

  return (
    <>
      <PageHeader
        id="insights-title"
        title="Insights"
        description="What came out of this project’s meetings. An AI suggestion counts only after a reviewer approves it."
      />
      <div
        className="insights-tabs"
        role="tablist"
        aria-labelledby="insights-title"
        onKeyDown={onKeyDown}
      >
        {shown.map(({ id, label }) => (
          <button
            key={id}
            ref={(element) => {
              if (element) tabs.current.set(id, element);
              else tabs.current.delete(id);
            }}
            type="button"
            role="tab"
            id={tabId(id)}
            className="insights-tab"
            aria-selected={id === active}
            aria-controls={id === active ? panelId : undefined}
            tabIndex={id === active ? 0 : -1}
            onClick={() => setChosen(id)}
          >
            {label}
            {id === 'review' && review.count !== null && review.count > 0 && (
              <span className="insights-tab-count">
                {review.count}
                {review.more && '+'}
                <span className="workspace-visually-hidden"> waiting</span>
              </span>
            )}
          </button>
        ))}
      </div>
      <div
        key={active}
        ref={panel}
        id={panelId}
        className="project-section insights-panel"
        role="tabpanel"
        aria-labelledby={tabId(active)}
        tabIndex={-1}
      >
        {active === 'review' && (
          <ReviewQueue
            controller={controller}
            projectId={projectId}
            reading={reading}
            onQueueChanged={review.refresh}
            onDecided={() => panel.current?.focus()}
            onOpenTasks={onOpenTasks}
          />
        )}
        {active === 'decisions' && (
          <ApprovedItems
            controller={controller}
            projectId={projectId}
            reading={reading}
            types={decisionTypes}
            label="decisions and questions"
            description="Approved decisions, agreements and open questions."
            emptyTitle="No decisions or questions yet"
          />
        )}
        {active === 'issues' && (
          <ApprovedItems
            controller={controller}
            projectId={projectId}
            reading={reading}
            types={issueTypes}
            label="issues"
            description="Approved problems raised in meetings."
            emptyTitle="No issues yet"
          />
        )}
        {active === 'rejected' && (
          <RejectedItems
            controller={controller}
            projectId={projectId}
            reading={reading}
          />
        )}
      </div>
    </>
  );
}
