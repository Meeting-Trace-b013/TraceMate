import type {
  Meeting,
  MeetingSummary,
  ProcessingJob,
  SummaryLanguageTag,
  TranscriptSegment,
  TranscriptSegmentPage,
} from '@tracemate/contracts';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  DesktopError,
  MeetingResults,
  ProjectSummary,
  ResultPart,
} from '../../bridge';
import { AttendancePanel } from '../meetings/AttendancePanel';
import { RetryProcessing } from '../meetings/RetryProcessing';
import { useMeetingHost } from '../meetings/useMeetingHost';
import type { AuthController } from '../auth/auth-controller';
import { useProcessingJob } from '../hooks/useProcessingJob';
import { languageDirection, textDirection } from '../language/text-direction';
import {
  jobStatusLabel,
  jobStatusTone,
  stageLabels,
} from '../meetings/finalize-labels';
import { isFinished } from '../meetings/finalize-model';
import {
  coverageWarning,
  findSegment,
  formatOffset,
  languageName,
  mergeSegments,
  notReadyText,
  offsetDuration,
  offsetWords,
  partUnavailableText,
  startsTurn,
  unavailableText,
  type PartName,
} from '../meetings/results-model';
import { runProjectRequest } from '../projects/project-requests';
import { useRealtime } from '../realtime/useRealtime';
import { PageStrip } from '../shell/PageStrip';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  StatusIndicator,
} from '../ui';
import '../meetings/finalize.css';
import '../meetings/results.css';

/** The most pages read to find one cited segment before giving up. */
export const maxEvidencePages = 20;

type Load =
  | { status: 'loading' }
  | { status: 'ready'; results: MeetingResults }
  | { status: 'failed'; error: DesktopError };

function isTransient(error: DesktopError): boolean {
  return error.kind === 'network' || error.kind === 'server-unavailable';
}

/** A refusal that trying again cannot fix. */
function isFinal(error: DesktopError): boolean {
  return error.kind === 'forbidden' || error.kind === 'not-found';
}

function failureTitle(error: DesktopError): string {
  if (error.kind === 'forbidden') return 'You cannot view these results';
  if (error.kind === 'not-found') return 'This meeting is not available';
  return 'The results could not be loaded';
}

/**
 * Meeting results: the AI summary with its evidence and the speaker-attributed
 * transcript of the meeting's latest processing job. Every project member may
 * open it; the server decides what each role can read.
 */
export function ResultsPage({
  controller,
  summary,
  meeting,
  onFinalize,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  meeting: Meeting;
  /** Opens Finalize & process; offered to the current Meeting Host only. */
  onFinalize?: (meeting: Meeting) => void;
}) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [generation, setGeneration] = useState(0);
  const latest = useRef(0);

  const read = useCallback(async () => {
    const current = ++latest.current;
    setRefreshing(true);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.getMeetingResults(meeting.id),
    );
    if (current !== latest.current) return;
    setRefreshing(false);
    setLoad((previous) =>
      result.ok
        ? { status: 'ready', results: result.value }
        : // A failed refresh keeps the results already on screen.
          previous.status === 'ready' && isTransient(result.error)
          ? previous
          : { status: 'failed', error: result.error },
    );
    if (result.ok) setGeneration((value) => value + 1);
  }, [controller, meeting.id]);

  useEffect(() => {
    void read();
    return () => {
      latest.current += 1;
    };
  }, [read]);

  // A rerun or a finished job changes what is shown (ADR 038). A reconnect is
  // not a reason to reload a transcript the reader is part way through.
  useRealtime(
    ['processing', 'meetings', 'projects'],
    { projectId: meeting.projectId, meetingId: meeting.id },
    (signal) => {
      if (signal.kind === 'resync' || signal.topic !== 'processing')
        setLoad({ status: 'loading' });
      void read();
    },
  );

  const manage = useMeetingHost(controller, meeting);

  return (
    <>
      <PageHeader
        id="results-title"
        title="Meeting results"
        description={<bdi dir="auto">{meeting.title}</bdi>}
        actions={
          <Button
            variant="ghost"
            icon="refresh"
            loading={refreshing && load.status !== 'loading'}
            disabled={load.status === 'loading'}
            onClick={() => void read()}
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
            loading: refreshing && load.status !== 'loading',
            disabled: load.status === 'loading',
            onSelect: () => void read(),
          },
        ]}
      />
      <section className="results" aria-labelledby="results-title">
        {load.status === 'loading' && (
          <LoadingState title="Loading the meeting results…" />
        )}
        {load.status === 'failed' && (
          <ErrorState
            title={failureTitle(load.error)}
            description={load.error.message}
            action={
              !isFinal(load.error) && (
                <Button onClick={() => void read()}>Try again</Button>
              )
            }
          />
        )}
        {load.status === 'ready' && (
          <ResultsView
            // New results replace the transcript pages read so far.
            key={generation}
            controller={controller}
            meeting={meeting}
            results={load.results}
            canRetry={manage}
            onFinalize={manage ? onFinalize : undefined}
            onRefresh={read}
          />
        )}
        {load.status === 'ready' && meeting.status !== 'scheduled' && (
          <AttendancePanel
            controller={controller}
            meeting={meeting}
            // The meeting panel's readers see everyone (FR-039).
            everyone={
              manage ||
              summary.role === 'leader' ||
              summary.role === 'co_leader'
            }
          />
        )}
      </section>
    </>
  );
}

function ResultsView({
  controller,
  meeting,
  results,
  canRetry,
  onFinalize,
  onRefresh,
}: {
  controller: AuthController;
  meeting: Meeting;
  results: MeetingResults;
  /** The current Meeting Host may retry a failed job. */
  canRetry: boolean;
  onFinalize?: (meeting: Meeting) => void;
  onRefresh: () => Promise<void>;
}) {
  const { job } = results;
  if (!job) {
    const ended = meeting.status === 'ended';
    return (
      <EmptyState
        title="This meeting has not been processed"
        description={
          !ended
            ? 'Results are available after the meeting ends and the Host processes it.'
            : onFinalize
              ? 'Check the recordings and start processing to get a transcript and summary.'
              : 'Results appear here after the Host processes the meeting.'
        }
        action={
          ended &&
          onFinalize && (
            <Button variant="primary" onClick={() => onFinalize(meeting)}>
              Finalize & process
            </Button>
          )
        }
      />
    );
  }
  if (!isFinished(job.status))
    return (
      <JobProgress
        controller={controller}
        meetingId={meeting.id}
        initial={job}
        onFinished={onRefresh}
      />
    );
  return (
    <FinishedResults
      controller={controller}
      job={job}
      summary={results.summary ?? notReady}
      transcript={results.transcript ?? notReady}
      canRetry={canRetry}
      onRetry={onRefresh}
    />
  );
}

/** A job still running. The page reads the results once it finishes. */
const notReady = { status: 'not-ready' } as const;

function JobProgress({
  controller,
  meetingId,
  initial,
  onFinished,
}: {
  controller: AuthController;
  meetingId: string;
  initial: ProcessingJob;
  onFinished: () => Promise<void>;
}) {
  const { job, stale, stopped } = useProcessingJob(
    controller,
    meetingId,
    initial,
  );
  const status = job?.status ?? initial.status;
  const finished = isFinished(status);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  useEffect(() => {
    if (finished) void finishedRef.current();
  }, [finished]);

  if (!job) return null;
  const warning = coverageWarning(job);
  return (
    <>
      <div className="results-progress">
        <div role="status" aria-live="polite" aria-atomic="true">
          <StatusIndicator tone={jobStatusTone(job.status)}>
            {jobStatusLabel(job.status)}
          </StatusIndicator>
        </div>
        {job.progressPercent !== null && !finished && (
          <div className="finalize-progress">
            <label htmlFor="results-progress-bar">Progress</label>
            <progress
              id="results-progress-bar"
              max={100}
              value={job.progressPercent}
            />
            <span className="finalize-percent">{job.progressPercent}%</span>
          </div>
        )}
        <p className="finalize-footnote">
          The transcript and summary appear here when processing finishes. This
          page updates on its own.
        </p>
      </div>
      {warning && <Notice tone="warning" {...warning} />}
      {stale && !finished && (
        <p className="finalize-notice" data-tone="warning">
          Cannot reach the server. Showing the last known progress. TraceMate
          keeps trying.
        </p>
      )}
      {stopped && (
        <p className="finalize-notice" data-tone="stopped">
          {stopped.message}
        </p>
      )}
    </>
  );
}

function Notice({
  tone,
  title,
  text,
  alert = false,
  children,
}: {
  tone: 'warning' | 'danger' | 'stopped' | 'info';
  title: string;
  text: string;
  alert?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className="finalize-notice"
      data-tone={tone}
      role={alert ? 'alert' : undefined}
    >
      <p className="finalize-notice-title">{title}</p>
      <p>
        <bdi dir="auto">{text}</bdi>
      </p>
      {children}
    </div>
  );
}

interface TranscriptState {
  segments: TranscriptSegment[];
  nextCursor: string | null;
  loading: boolean;
  error: DesktopError | null;
}

function initialTranscript(
  part: ResultPart<TranscriptSegmentPage>,
): TranscriptState {
  return part.status === 'ready'
    ? {
        segments: mergeSegments([], part.value.items),
        nextCursor: part.value.nextCursor,
        loading: false,
        error: null,
      }
    : { segments: [], nextCursor: null, loading: false, error: null };
}

function FinishedResults({
  summary,
  controller,
  job,
  transcript: firstPage,
  canRetry,
  onRetry,
}: {
  controller: AuthController;
  job: ProcessingJob;
  summary: ResultPart<MeetingSummary>;
  transcript: ResultPart<TranscriptSegmentPage>;
  canRetry: boolean;
  onRetry: () => Promise<void>;
}) {
  const [transcript, setTranscript] = useState(() =>
    initialTranscript(firstPage),
  );
  // The latest transcript state, for the evidence search between renders.
  const current = useRef(transcript);
  current.current = transcript;
  const cursors = useRef(new Set<string>());
  const mounted = useRef(true);
  // `visit` changes on every jump, so the same source can be shown again.
  const [highlight, setHighlight] = useState<{
    id: string;
    visit: number;
  } | null>(null);
  const [evidenceNotice, setEvidenceNotice] = useState<string | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Reads the next page once. Returns the merged segments, or null. */
  const loadMore = useCallback(async (): Promise<
    TranscriptSegment[] | null
  > => {
    const state = current.current;
    const cursor = state.nextCursor;
    if (!cursor || state.loading) return null;
    // A cursor the server already gave once would loop forever.
    if (cursors.current.has(cursor)) {
      current.current = { ...state, nextCursor: null };
      setTranscript(current.current);
      return null;
    }
    current.current = { ...state, loading: true, error: null };
    setTranscript(current.current);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.listTranscriptSegments({
        meetingId: job.meetingId,
        jobId: job.id,
        cursor,
      }),
    );
    if (!mounted.current) return null;
    if (!result.ok) {
      current.current = {
        ...current.current,
        loading: false,
        error: result.error,
      };
      setTranscript(current.current);
      return null;
    }
    cursors.current.add(cursor);
    const segments = mergeSegments(
      current.current.segments,
      result.value.items,
    );
    current.current = {
      segments,
      nextCursor: result.value.nextCursor,
      loading: false,
      error: null,
    };
    setTranscript(current.current);
    return segments;
  }, [controller, job.id, job.meetingId]);

  const showEvidence = useCallback(
    async (segmentId: string, origin: HTMLElement) => {
      returnTo.current = origin;
      setEvidenceNotice(null);
      let segments = current.current.segments;
      for (
        let page = 0;
        !findSegment(segments, segmentId) && page < maxEvidencePages;
        page += 1
      ) {
        const more = await loadMore();
        if (!more) break;
        segments = more;
      }
      if (!mounted.current) return;
      const found = findSegment(segments, segmentId);
      if (found)
        setHighlight((previous) => ({
          id: found.id,
          visit: (previous?.visit ?? 0) + 1,
        }));
      else
        setEvidenceNotice(
          current.current.error
            ? 'The transcript could not be loaded to show this source. Try again below.'
            : 'This source is not in the transcript of this job.',
        );
    },
    [loadMore],
  );

  // Move to the highlighted segment once it is on screen.
  useLayoutEffect(() => {
    if (!highlight) return;
    const element = document.getElementById(segmentElementId(highlight.id));
    if (!element) return;
    element.focus({ preventScroll: true });
    const reduced = window.matchMedia?.(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    element.scrollIntoView?.({
      block: 'center',
      behavior: reduced ? 'auto' : 'smooth',
    });
  }, [highlight]);

  const backToSummary = useCallback(() => {
    const origin = returnTo.current;
    setHighlight(null);
    if (origin?.isConnected) {
      origin.focus();
    }
  }, []);

  const warning = coverageWarning(job);
  const bothUnavailable =
    summary.status === 'unavailable' && firstPage.status === 'unavailable';

  return (
    <>
      {job.status === 'failed' && (
        <Notice
          tone="danger"
          alert
          title={
            job.failure
              ? `Processing failed while ${stageLabels[job.failure.stage].toLowerCase()}`
              : 'Processing failed'
          }
          text={
            (job.failure?.message ? `${job.failure.message} ` : '') +
            'Any results the server kept are shown below.'
          }
        >
          {canRetry && (
            <RetryProcessing
              controller={controller}
              job={job}
              onRetried={() => void onRetry()}
              onOutOfDate={() => void onRetry()}
            />
          )}
        </Notice>
      )}
      {job.status === 'cancelled' && (
        <Notice
          tone="stopped"
          title="Processing was cancelled"
          text="Any results the server kept are shown below."
        />
      )}
      {warning && <Notice tone="warning" {...warning} />}
      {bothUnavailable ? (
        <Notice tone="info" {...unavailableText} />
      ) : (
        <div className="results-body">
          <SummaryPanel
            controller={controller}
            job={job}
            part={summary}
            segments={transcript.segments}
            notice={evidenceNotice}
            onEvidence={showEvidence}
            onRetry={onRetry}
          />
          <TranscriptPanel
            part={firstPage}
            jobStatus={job.status}
            state={transcript}
            highlight={highlight?.id ?? null}
            onLoadMore={() => void loadMore()}
            onBack={backToSummary}
            onRetry={onRetry}
          />
        </div>
      )}
    </>
  );
}

function segmentElementId(id: string): string {
  return `results-segment-${id.toLowerCase()}`;
}

function PartState({
  part,
  name,
  jobStatus,
  onRetry,
}: {
  part: Exclude<ResultPart<unknown>, { status: 'ready' }>;
  name: PartName;
  jobStatus: ProcessingJob['status'];
  onRetry: () => Promise<void>;
}) {
  if (part.status === 'not-ready')
    return <EmptyState {...partText(notReadyText(name, jobStatus))} />;
  if (part.status === 'unavailable')
    return <EmptyState {...partText(partUnavailableText(name))} />;
  return (
    <ErrorState
      title={
        part.error.kind === 'forbidden'
          ? `Your project role cannot read the ${name}`
          : `The ${name} could not be loaded`
      }
      description={part.error.message}
      action={
        !isFinal(part.error) && (
          <Button onClick={() => void onRetry()}>Try again</Button>
        )
      }
    />
  );
}

const partText = ({ title, text }: { title: string; text: string }) => ({
  title,
  description: text,
});

function SummaryPanel({
  controller,
  job,
  part: firstPart,
  segments,
  notice,
  onEvidence,
  onRetry,
}: {
  controller: AuthController;
  job: ProcessingJob;
  part: ResultPart<MeetingSummary>;
  segments: readonly TranscriptSegment[];
  notice: string | null;
  onEvidence: (segmentId: string, origin: HTMLElement) => void;
  onRetry: () => Promise<void>;
}) {
  const [part, setPart] = useState(firstPart);
  const [saving, setSaving] = useState<SummaryLanguageTag | null>(null);
  const [languageError, setLanguageError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const changeLanguage = async (language: SummaryLanguageTag) => {
    if (saving) return;
    setSaving(language);
    setLanguageError(null);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.setSummaryLanguage({
        meetingId: job.meetingId,
        jobId: job.id,
        language,
      }),
    );
    if (!mounted.current) return;
    setSaving(null);
    // A failed change keeps the summary already on screen.
    if (result.ok) setPart({ status: 'ready', value: result.value });
    else setLanguageError(result.error.message);
  };

  const summary = part.status === 'ready' ? part.value : null;
  const empty =
    summary &&
    !summary.summary.trim() &&
    !summary.topics.length &&
    !summary.nextSteps.length;
  return (
    <section className="results-panel" aria-labelledby="results-summary-title">
      <div className="finalize-group-heading">
        <h2 id="results-summary-title">Summary</h2>
        {summary && (
          <p className="finalize-sub">
            AI-generated · {languageName(summary.languageTag)}
          </p>
        )}
      </div>
      {summary && summary.availableLanguages.length > 1 && (
        <div
          className="results-language"
          role="group"
          aria-label="Summary language"
        >
          {summary.availableLanguages.map((language) => (
            <Button
              key={language}
              aria-pressed={summary.languageTag === language}
              loading={saving === language}
              onClick={() => {
                if (summary.languageTag !== language)
                  void changeLanguage(language);
              }}
            >
              {languageName(language)}
            </Button>
          ))}
        </div>
      )}
      {languageError && (
        <p className="finalize-error" role="alert">
          {languageError}
        </p>
      )}
      {part.status !== 'ready' ? (
        <PartState
          part={part}
          name="summary"
          jobStatus={job.status}
          onRetry={onRetry}
        />
      ) : empty ? (
        <EmptyState
          title="The summary is empty"
          description="The summary step found nothing it could support with the transcript."
        />
      ) : (
        <div
          className="results-summary"
          lang={summary!.languageTag}
          // Every line follows the summary's language, not its first word.
          dir={languageDirection(summary!.languageTag)}
        >
          {summary!.summary.trim() && (
            <p className="results-overview">{summary!.summary}</p>
          )}
          {summary!.topics.length > 0 && (
            <>
              <h3 className="results-subheading">Key topics</h3>
              <ul className="results-points">
                {summary!.topics.map((topic, index) => (
                  <li key={index}>
                    <p className="results-point-title">{topic.title}</p>
                    {topic.summary.trim() && <p>{topic.summary}</p>}
                    <Evidence
                      ids={topic.evidenceSegmentIds}
                      label={topic.title}
                      segments={segments}
                      onEvidence={onEvidence}
                    />
                  </li>
                ))}
              </ul>
            </>
          )}
          {summary!.nextSteps.length > 0 && (
            <>
              <h3 className="results-subheading">Next steps</h3>
              <ul className="results-points">
                {summary!.nextSteps.map((step, index) => (
                  <li key={index}>
                    <p>{step.text}</p>
                    <Evidence
                      ids={step.evidenceSegmentIds}
                      label={step.text}
                      segments={segments}
                      onEvidence={onEvidence}
                    />
                  </li>
                ))}
              </ul>
              <p className="finalize-footnote" lang="en">
                <bdi dir="ltr">
                  Next steps are suggestions from the summary. They are not
                  tasks until they are reviewed.
                </bdi>
              </p>
            </>
          )}
        </div>
      )}
      <p className="results-evidence-notice" role="status" aria-live="polite">
        {notice}
      </p>
    </section>
  );
}

function Evidence({
  ids,
  label,
  segments,
  onEvidence,
}: {
  ids: readonly string[];
  label: string;
  segments: readonly TranscriptSegment[];
  onEvidence: (segmentId: string, origin: HTMLElement) => void;
}) {
  return (
    <div className="results-evidence" lang="en">
      <span className="finalize-sub">Evidence</span>
      {ids.map((id, index) => {
        const segment = findSegment(segments, id);
        return (
          <button
            key={id}
            type="button"
            className="results-evidence-link"
            aria-label={
              segment
                ? `Show in transcript: ${segment.speakerName} at ${offsetWords(segment.startMs)}, for “${label}”`
                : `Show source ${index + 1} in transcript, for “${label}”`
            }
            onClick={(event) => onEvidence(id, event.currentTarget)}
          >
            {segment ? formatOffset(segment.startMs) : `Source ${index + 1}`}
          </button>
        );
      })}
    </div>
  );
}

function TranscriptPanel({
  part,
  jobStatus,
  state,
  highlight,
  onLoadMore,
  onBack,
  onRetry,
}: {
  part: ResultPart<TranscriptSegmentPage>;
  jobStatus: ProcessingJob['status'];
  state: TranscriptState;
  highlight: string | null;
  onLoadMore: () => void;
  onBack: () => void;
  onRetry: () => Promise<void>;
}) {
  const { segments, nextCursor, loading, error } = state;
  return (
    <section
      className="results-panel"
      aria-labelledby="results-transcript-title"
    >
      <div className="finalize-group-heading">
        <h2 id="results-transcript-title">Transcript</h2>
        {part.status === 'ready' && segments.length > 0 && (
          <p className="finalize-counts">
            {segments.length} {segments.length === 1 ? 'segment' : 'segments'}{' '}
            shown{nextCursor ? ' · more available' : ''}
          </p>
        )}
      </div>
      {part.status !== 'ready' ? (
        <PartState
          part={part}
          name="transcript"
          jobStatus={jobStatus}
          onRetry={onRetry}
        />
      ) : segments.length === 0 && !nextCursor ? (
        <EmptyState
          title="No speech was transcribed"
          description="The recordings in this job contained no transcribed speech."
        />
      ) : (
        <>
          <p className="finalize-footnote">
            Times are from the start of the meeting. Each line comes from that
            speaker’s own microphone.
          </p>
          <ol className="results-segments">
            {segments.map((segment, index) => {
              const turn = startsTurn(segment, segments[index - 1]);
              const highlighted = highlight === segment.id;
              return (
                <li
                  key={segment.id}
                  id={segmentElementId(segment.id)}
                  className="results-segment"
                  data-turn={turn ? 'start' : 'continued'}
                  data-highlighted={highlighted || undefined}
                  tabIndex={-1}
                >
                  <p className="results-segment-meta">
                    <time
                      className="results-time"
                      dateTime={offsetDuration(segment.startMs)}
                    >
                      {formatOffset(segment.startMs)}
                    </time>
                    <span
                      className={
                        turn
                          ? 'results-speaker'
                          : 'results-speaker results-visually-hidden'
                      }
                      dir="auto"
                    >
                      {segment.speakerName}
                    </span>
                  </p>
                  <p
                    className="results-text"
                    dir={textDirection(segment.text)}
                    lang={segment.languageTag ?? undefined}
                  >
                    {segment.text}
                  </p>
                  {highlighted && (
                    <Button
                      variant="ghost"
                      className="results-back"
                      onClick={onBack}
                    >
                      Back to summary
                    </Button>
                  )}
                </li>
              );
            })}
          </ol>
          {error && (
            <p className="finalize-error" role="alert">
              {error.message}
            </p>
          )}
          {nextCursor && (
            <div className="results-more">
              <Button loading={loading} onClick={onLoadMore}>
                {error ? 'Try again' : 'Load more'}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
