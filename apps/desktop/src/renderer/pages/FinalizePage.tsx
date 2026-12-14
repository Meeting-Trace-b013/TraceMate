import type { Meeting, ProcessingJob } from '@tracemate/contracts';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  DesktopError,
  FinalizeOverview,
  ProjectSummary,
} from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { useProcessingJob } from '../hooks/useProcessingJob';
import {
  jobStatusLabel,
  jobStatusTone,
  omissionReasonLabel,
  readinessText,
  stageLabels,
  stepStateLabels,
  uploadStateLabels,
  uploadStateTones,
} from '../meetings/finalize-labels';
import {
  assessFinalization,
  coverageRows,
  groupOmissions,
  isFinished,
  omissionChoiceKey,
  sessionDetail,
  stageSteps,
  unnamedParticipant,
  type CoverageRow,
} from '../meetings/finalize-model';
import { canManageMeetings } from '../meetings/meeting-fields';
import { runProjectRequest } from '../projects/project-requests';
import { newRequestId } from '../services/request-id';
import {
  Button,
  Checkbox,
  Dialog,
  ErrorState,
  LoadingState,
  PageHeader,
  StatusIndicator,
} from '../ui';
import '../meetings/finalize.css';

/** Refusals after which the coverage on screen is out of date. */
const coverageConflicts = new Set([
  'recordings_incomplete',
  'invalid_omission',
  'no_recordings_to_process',
  'meeting_not_ended',
  'processing_already_requested',
]);

/** A failure worth retrying with the same choice and the same key. */
function isTransient(error: DesktopError): boolean {
  return error.kind === 'network' || error.kind === 'server-unavailable';
}

export function FinalizePage({
  controller,
  summary,
  meeting,
  onResults,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  meeting: Meeting;
  /** Opens the meeting's results once its job has finished. */
  onResults?: (meeting: Meeting) => void;
}) {
  const allowed = canManageMeetings(summary.role);
  return allowed ? (
    <FinalizeBody
      controller={controller}
      meeting={meeting}
      onResults={onResults}
    />
  ) : (
    <>
      <PageHeader
        id="finalize-title"
        title="Finalize & process"
        description={<bdi dir="auto">{meeting.title}</bdi>}
      />
      <p className="finalize-notice" data-tone="stopped" role="status">
        Finalize & process is available to owners and leaders of this project.
      </p>
    </>
  );
}

type Load =
  | { status: 'loading' }
  | { status: 'ready'; overview: FinalizeOverview }
  | { status: 'failed'; error: DesktopError };

function FinalizeBody({
  controller,
  meeting,
  onResults,
}: {
  controller: AuthController;
  meeting: Meeting;
  onResults?: (meeting: Meeting) => void;
}) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const generation = useRef(0);

  const read = useCallback(async () => {
    const current = ++generation.current;
    setRefreshing(true);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.getFinalizeOverview(meeting.id),
    );
    if (current !== generation.current) return;
    setRefreshing(false);
    setLoad((previous) =>
      result.ok
        ? { status: 'ready', overview: result.value }
        : // A failed refresh keeps the last good coverage on screen.
          previous.status === 'ready' && isTransient(result.error)
          ? previous
          : { status: 'failed', error: result.error },
    );
    return result;
  }, [controller, meeting.id]);

  useEffect(() => {
    void read();
    return () => {
      generation.current += 1;
    };
  }, [read]);

  const job = load.status === 'ready' ? load.overview.latestJob : null;

  return (
    <>
      <PageHeader
        id="finalize-title"
        title="Finalize & process"
        description={<bdi dir="auto">{meeting.title}</bdi>}
        actions={
          !job && (
            <Button
              variant="ghost"
              icon="refresh"
              loading={refreshing && load.status !== 'loading'}
              disabled={load.status === 'loading'}
              onClick={() => void read()}
            >
              Refresh
            </Button>
          )
        }
      />
      <section className="finalize" aria-labelledby="finalize-title">
        {load.status === 'loading' && (
          <LoadingState title="Checking the recordings…" />
        )}
        {load.status === 'failed' && (
          <ErrorState
            title="The recordings could not be checked"
            description={load.error.message}
            action={
              load.error.kind !== 'forbidden' &&
              load.error.kind !== 'not-found' && (
                <Button onClick={() => void read()}>Try again</Button>
              )
            }
          />
        )}
        {load.status === 'ready' &&
          (load.overview.latestJob ? (
            <ProcessingView
              key={load.overview.latestJob.id}
              controller={controller}
              meetingId={meeting.id}
              initial={load.overview.latestJob}
              names={load.overview.names}
              onResults={onResults && (() => onResults(meeting))}
            />
          ) : (
            <CoverageView
              controller={controller}
              meetingId={meeting.id}
              overview={load.overview}
              onRefresh={read}
              onRequested={(requested) =>
                setLoad({
                  status: 'ready',
                  overview: { ...load.overview, latestJob: requested },
                })
              }
            />
          ))}
      </section>
    </>
  );
}

function CoverageView({
  controller,
  meetingId,
  overview,
  onRefresh,
  onRequested,
}: {
  controller: AuthController;
  meetingId: string;
  overview: FinalizeOverview;
  onRefresh: () => Promise<unknown>;
  onRequested: (job: ProcessingJob) => void;
}) {
  const { coverage, names } = overview;
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<DesktopError | null>(null);
  const inFlight = useRef(false);
  const request = useRef<{ choice: string; id: string } | null>(null);
  const hintId = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);

  const rows = useMemo(() => coverageRows(coverage, names), [coverage, names]);
  const readiness = assessFinalization(coverage, selected);
  const counts = {
    complete: rows.filter((row) => row.uploadStatus === 'complete').length,
    incomplete: rows.filter((row) => row.uploadStatus === 'incomplete').length,
    missing: rows.filter((row) => row.uploadStatus === 'missing').length,
  };
  const notice = readinessText(readiness, counts.missing, counts.incomplete);
  const canChoose = coverage.meetingStatus === 'ended' && counts.complete > 0;
  const ready =
    readiness.kind === 'ready-complete' || readiness.kind === 'ready-partial';
  const omitted = readiness.kind === 'ready-partial' ? readiness.omitted : [];
  const omittedRows = rows.filter((row) =>
    omitted.some((id) => id === row.participantId),
  );

  function toggle(id: string, leaveOut: boolean) {
    setError(null);
    setSelected((previous) => {
      const next = new Set(previous);
      if (leaveOut) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function openConfirm() {
    if (!ready) return;
    setError(null);
    setAcknowledged(false);
    setConfirming(true);
  }

  async function submit() {
    if (inFlight.current || !ready) return;
    if (omitted.length && !acknowledged) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    // The same choice keeps its key, so a retry cannot start a second job.
    const choice = omissionChoiceKey(omitted);
    if (request.current?.choice !== choice)
      request.current = { choice, id: newRequestId() };
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.requestProcessing({
        meetingId,
        omitParticipantIds: omitted,
        requestId: request.current!.id,
      }),
    );
    inFlight.current = false;
    setSubmitting(false);
    if (result.ok) {
      setConfirming(false);
      onRequested(result.value);
      return;
    }
    setError(result.error);
    if (isTransient(result.error)) return;
    // The server refused this choice, which releases its key.
    request.current = null;
    setConfirming(false);
    if (result.error.code && coverageConflicts.has(result.error.code))
      await onRefresh();
  }

  return (
    <>
      <div
        className="finalize-notice"
        data-tone={notice.tone}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <p className="finalize-notice-title">{notice.title}</p>
        <p>{notice.text}</p>
      </div>

      {rows.length > 0 && (
        <section
          className="finalize-group"
          aria-labelledby="finalize-recordings"
        >
          <div className="finalize-group-heading">
            <h2 id="finalize-recordings">Expected recordings</h2>
            <p className="finalize-counts">
              {rows.length} expected · {counts.complete} complete
              {counts.incomplete > 0 && ` · ${counts.incomplete} incomplete`}
              {counts.missing > 0 && ` · ${counts.missing} missing`}
            </p>
          </div>
          <ul className="finalize-rows">
            {rows.map((row) => (
              <ParticipantRow
                key={row.participantId}
                row={row}
                choosable={canChoose && row.uploadStatus !== 'complete'}
                leftOut={selected.has(row.participantId)}
                disabled={submitting}
                onToggle={(leaveOut) => toggle(row.participantId, leaveOut)}
              />
            ))}
          </ul>
          <p className="finalize-footnote">
            Only participants who agreed to be recorded are expected. Counts
            come from what the server has received and verified.
          </p>
        </section>
      )}

      {error && !confirming && (
        <p className="finalize-error" role="alert">
          {error.message}
        </p>
      )}

      {coverage.meetingStatus === 'ended' && rows.length > 0 && (
        <div className="finalize-actions">
          <Button
            variant="primary"
            disabled={!ready}
            loading={submitting && !confirming}
            aria-describedby={hintId}
            onClick={openConfirm}
          >
            {omitted.length
              ? `Process without ${omitted.length} ${omitted.length === 1 ? 'participant' : 'participants'}`
              : 'Finalize & process'}
          </Button>
          <p id={hintId} className="finalize-hint">
            {ready
              ? 'You confirm before processing starts. It can be requested once per meeting.'
              : readiness.kind === 'blocked'
                ? `Decide about ${readiness.undecided.length} more ${readiness.undecided.length === 1 ? 'participant' : 'participants'}: wait for their upload or leave them out.`
                : notice.text}
          </p>
        </div>
      )}

      <Dialog
        open={confirming}
        title={
          omitted.length
            ? `Process without ${omitted.length} ${omitted.length === 1 ? 'participant' : 'participants'}?`
            : 'Start processing?'
        }
        description={
          omitted.length
            ? 'The recordings of the people below will not be processed. Recordings that arrive later cannot be added to this job.'
            : `All ${counts.complete} expected recordings will be transcribed and analysed. Processing can be requested once for this meeting.`
        }
        // Leaving people out cannot be undone, so it starts on the safe choice.
        initialFocus={omitted.length ? cancelButton : confirmButton}
        dismissDisabled={submitting}
        onDismiss={() => setConfirming(false)}
      >
        {omittedRows.length > 0 && (
          <ul className="finalize-omitted">
            {omittedRows.map((row) => (
              <li key={row.participantId}>
                <bdi dir="auto">{row.name}</bdi>
                <span className="finalize-sub">
                  {uploadStateLabels[row.uploadStatus]}
                </span>
              </li>
            ))}
          </ul>
        )}
        {omitted.length > 0 && (
          <Checkbox
            checked={acknowledged}
            disabled={submitting}
            onChange={(event) => setAcknowledged(event.currentTarget.checked)}
          >
            I understand their recordings will not be processed for this
            meeting.
          </Checkbox>
        )}
        {error && confirming && (
          <p className="tm-field-error finalize-dialog-error" role="alert">
            {error.message}
          </p>
        )}
        <div className="finalize-dialog-actions">
          <Button
            ref={cancelButton}
            disabled={submitting}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </Button>
          <Button
            ref={confirmButton}
            variant="primary"
            loading={submitting}
            disabled={omitted.length > 0 && !acknowledged}
            onClick={() => void submit()}
          >
            {error && isTransient(error)
              ? 'Try again'
              : omitted.length
                ? 'Process without them'
                : 'Start processing'}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

function ParticipantRow({
  row,
  choosable,
  leftOut,
  disabled,
  onToggle,
}: {
  row: CoverageRow;
  choosable: boolean;
  leftOut: boolean;
  disabled: boolean;
  onToggle: (leaveOut: boolean) => void;
}) {
  return (
    <li className="finalize-row" data-upload={row.uploadStatus}>
      <div className="finalize-row-main">
        <p className="finalize-name" dir="auto" title={row.name}>
          {row.name}
        </p>
        <StatusIndicator tone={uploadStateTones[row.uploadStatus]}>
          {uploadStateLabels[row.uploadStatus]}
        </StatusIndicator>
      </div>
      <ul className="finalize-sessions">
        {row.sessions.length === 0 ? (
          <li>No recording session reached the server.</li>
        ) : (
          row.sessions.map((session, index) => (
            <li key={session.sessionId}>
              {row.sessions.length > 1 && `Session ${index + 1}: `}
              {sessionDetail(session)}
            </li>
          ))
        )}
      </ul>
      {choosable && (
        <Checkbox
          className="finalize-leave-out"
          checked={leftOut}
          disabled={disabled}
          aria-label={`Leave out of processing: ${row.name}`}
          onChange={(event) => onToggle(event.currentTarget.checked)}
        >
          Leave out of processing
        </Checkbox>
      )}
    </li>
  );
}

function ProcessingView({
  controller,
  meetingId,
  initial,
  names,
  onResults,
}: {
  controller: AuthController;
  meetingId: string;
  initial: ProcessingJob;
  names: Readonly<Record<string, string>>;
  onResults?: () => void;
}) {
  const { job, stale, stopped } = useProcessingJob(
    controller,
    meetingId,
    initial,
  );
  if (!job) return null;
  const steps = stageSteps(job);
  const omissions = groupOmissions(job);
  const finished = isFinished(job.status);

  return (
    <>
      <div
        className="finalize-job-status"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <StatusIndicator tone={jobStatusTone(job.status)}>
          {jobStatusLabel(job.status)}
        </StatusIndicator>
      </div>
      {finished && onResults && (
        <div className="finalize-actions">
          <Button variant="primary" onClick={onResults}>
            View results
          </Button>
        </div>
      )}

      {job.progressPercent !== null && !finished && (
        <div className="finalize-progress">
          <label htmlFor="finalize-progress-bar">Progress</label>
          <progress
            id="finalize-progress-bar"
            max={100}
            value={job.progressPercent}
          />
          <span className="finalize-percent">{job.progressPercent}%</span>
        </div>
      )}

      <ol className="finalize-steps" aria-label="Processing stages">
        {steps.map(({ stage, state }) => (
          <li key={stage} data-state={state}>
            <span className="finalize-step-name">{stageLabels[stage]}</span>
            <span className="finalize-sub">{stepStateLabels[state]}</span>
          </li>
        ))}
      </ol>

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

      {job.status === 'failed' && job.failure && (
        <div className="finalize-notice" data-tone="danger" role="alert">
          <p className="finalize-notice-title">
            Failed while {stageLabels[job.failure.stage].toLowerCase()}
          </p>
          <p>
            <bdi dir="auto">{job.failure.message}</bdi>
          </p>
          <p className="finalize-sub">
            Rerunning is not available on this screen yet.
          </p>
        </div>
      )}

      <section className="finalize-group" aria-labelledby="finalize-inputs">
        <div className="finalize-group-heading">
          <h2 id="finalize-inputs">Recordings in this job</h2>
        </div>
        {job.inputCoverage === 'complete' ? (
          <p className="finalize-footnote">
            Every expected recording is included.
          </p>
        ) : (
          <>
            <p className="finalize-footnote">
              Processed without the participants below.
            </p>
            <ul className="finalize-omitted">
              {omissions.map((group) => (
                <li key={group.participantId}>
                  <bdi dir="auto">
                    {names[group.participantId.toLowerCase()] ??
                      unnamedParticipant}
                  </bdi>
                  <span className="finalize-sub">
                    {group.reasons.map(omissionReasonLabel).join(', ')}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}
