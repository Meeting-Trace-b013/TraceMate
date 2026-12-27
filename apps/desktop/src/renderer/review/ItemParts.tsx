import type { ExtractedItem, ReviewEvidenceLine } from '@tracemate/contracts';
import type { ReactNode } from 'react';
import { textDirection } from '../language/text-direction';
import { formatOffset, offsetDuration } from '../meetings/results-model';
import { Button } from '../ui';
import { PageStrip, type StripAction } from '../shell/PageStrip';
import type { MeetingGroup } from './review-model';

/** What a section of the Insights page shows, and its own Refresh. */
export function SectionIntro({
  description,
  refreshing,
  onRefresh,
  shortcuts = [],
}: {
  description: string;
  refreshing: boolean;
  onRefresh: () => void;
  /** Further actions for the sidebar's strip. */
  shortcuts?: StripAction[];
}) {
  return (
    <div className="insights-intro">
      <p>{description}</p>
      <Button
        variant="ghost"
        icon="refresh"
        loading={refreshing}
        onClick={onRefresh}
      >
        Refresh
      </Button>
      <PageStrip
        actions={[
          {
            icon: 'refresh',
            label: 'Refresh',
            loading: refreshing,
            onSelect: onRefresh,
          },
          ...shortcuts,
        ]}
      />
    </div>
  );
}

/** One meeting's items under its title, with how many there are. */
export function MeetingItems<T>({
  group,
  children,
}: {
  group: MeetingGroup<T>;
  children: ReactNode;
}) {
  const id = `review-meeting-${group.meetingId}`;
  return (
    <section className="review-meeting" aria-labelledby={id}>
      <h2 id={id} className="review-meeting-title">
        <bdi dir="auto">{group.meetingTitle}</bdi>{' '}
        <span className="task-count">{group.entries.length}</span>
      </h2>
      <ul className="review-cards">{children}</ul>
    </section>
  );
}

/** The transcript lines an item rests on (FR-014). */
export function ItemEvidence({
  item,
  evidence,
}: {
  item: Pick<ExtractedItem, 'evidenceSegmentIds'>;
  evidence: readonly ReviewEvidenceLine[];
}) {
  const hidden = item.evidenceSegmentIds.length - evidence.length;
  return (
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
              <q
                className="review-evidence-text"
                dir={textDirection(line.text)}
              >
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
  );
}
