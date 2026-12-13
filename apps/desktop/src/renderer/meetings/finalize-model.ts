import type {
  MeetingRecordingCoverage,
  ProcessingJob,
  ProcessingStage,
  RecordingSessionCoverage,
  SequenceRange,
} from '@tracemate/contracts';

/**
 * Finalize & process eligibility for the leader's screen (Task 3.21). This is
 * a preview of the server's rules in ADR 030: the server rechecks coverage,
 * consent and role under the meeting lock, and its answer always wins.
 */

export type UploadState =
  MeetingRecordingCoverage['expectedParticipants'][number]['uploadStatus'];

export interface CoverageRow {
  participantId: string;
  name: string;
  uploadStatus: UploadState;
  sessions: RecordingSessionCoverage[];
}

export type Readiness =
  /** Uploads and Finalize wait for the meeting to end. */
  | { kind: 'not-ended' }
  /** Nobody granted consent, so there is nothing to process. */
  | { kind: 'nobody-expected' }
  /** No expected participant is complete, so even a partial job is refused. */
  | { kind: 'no-complete' }
  /** Some missing or incomplete participants are neither in nor left out. */
  | { kind: 'blocked'; undecided: string[] }
  /** Every expected recording is in. */
  | { kind: 'ready-complete' }
  /** Every outstanding participant is named to leave out. */
  | { kind: 'ready-partial'; omitted: string[] }
  /** Coverage is complete but the server says Finalize is not available. */
  | { kind: 'unavailable' };

/** A name that is not on the participant list still gets a row. */
export const unnamedParticipant = 'Participant';

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function coverageRows(
  coverage: MeetingRecordingCoverage,
  names: Readonly<Record<string, string>>,
): CoverageRow[] {
  const order: Record<UploadState, number> = {
    missing: 0,
    incomplete: 1,
    complete: 2,
  };
  return coverage.expectedParticipants
    .map((entry) => ({
      participantId: entry.participantId,
      name: names[entry.participantId.toLowerCase()] ?? unnamedParticipant,
      uploadStatus: entry.uploadStatus,
      sessions: entry.sessions as RecordingSessionCoverage[],
    }))
    .sort(
      (a, b) =>
        order[a.uploadStatus] - order[b.uploadStatus] ||
        a.name.localeCompare(b.name),
    );
}

/** The participants who are missing or incomplete, in coverage order. */
export function outstandingIds(coverage: MeetingRecordingCoverage): string[] {
  return coverage.expectedParticipants
    .filter((entry) => entry.uploadStatus !== 'complete')
    .map((entry) => entry.participantId);
}

/**
 * Keeps only the chosen IDs that are still outstanding. After a refresh, a
 * participant whose upload completed drops out of the choice by itself.
 */
export function effectiveOmissions(
  coverage: MeetingRecordingCoverage,
  selected: ReadonlySet<string>,
): string[] {
  const chosen = [...selected];
  return outstandingIds(coverage).filter((id) =>
    chosen.some((pick) => sameId(pick, id)),
  );
}

export function assessFinalization(
  coverage: MeetingRecordingCoverage,
  selected: ReadonlySet<string>,
): Readiness {
  if (coverage.meetingStatus !== 'ended') return { kind: 'not-ended' };
  const expected = coverage.expectedParticipants;
  if (expected.length === 0) return { kind: 'nobody-expected' };
  if (!expected.some((entry) => entry.uploadStatus === 'complete'))
    return { kind: 'no-complete' };
  const outstanding = outstandingIds(coverage);
  if (outstanding.length === 0)
    return coverage.eligibleForFinalization
      ? { kind: 'ready-complete' }
      : { kind: 'unavailable' };
  const omitted = effectiveOmissions(coverage, selected);
  const undecided = outstanding.filter((id) => !omitted.includes(id));
  return undecided.length
    ? { kind: 'blocked', undecided }
    : { kind: 'ready-partial', omitted };
}

/** The key for one choice of omissions, so a changed choice gets a new key. */
export function omissionChoiceKey(omitted: readonly string[]): string {
  return omitted
    .map((id) => id.toLowerCase())
    .sort()
    .join(',');
}

function rangeText({ first, last }: SequenceRange): string {
  return first === last ? `${first}` : `${first}–${last}`;
}

/**
 * One line per session, from the server's receipts and sealed manifest. A
 * session is incomplete with nothing missing only when it was recorded under
 * an earlier consent decision (ADR 030), so it cannot be used.
 */
export function sessionDetail(session: RecordingSessionCoverage): string {
  const received = session.receivedChunkCount;
  const expected = session.expectedChunkCount;
  if (expected === null)
    return `${received} ${received === 1 ? 'chunk' : 'chunks'} received · recording not finished on the laptop`;
  if (expected === 0 && received === 0) return 'Finished with no audio';
  const counted = `${received} of ${expected} chunks received`;
  if (session.uploadStatus === 'complete') return counted;
  const ranges = session.missingSequenceRanges;
  if (ranges.length === 0)
    return `${counted} · recorded under an earlier consent decision`;
  const [only] = ranges;
  const single = ranges.length === 1 && only?.first === only?.last;
  return `${counted} · missing ${single ? 'chunk' : 'chunks'} ${ranges.map(rangeText).join(', ')}`;
}

export const processingStageOrder: readonly ProcessingStage[] = [
  'preparing',
  'transcribing',
  'synchronizing',
  'extracting',
  'summarizing',
  'validating',
];

export type StepState = 'done' | 'current' | 'failed' | 'waiting';

export function isFinished(status: ProcessingJob['status']): boolean {
  return (
    status === 'succeeded' || status === 'failed' || status === 'cancelled'
  );
}

/** Where each stage stands, from the job's status and failure. */
export function stageSteps(
  job: ProcessingJob,
): { stage: ProcessingStage; state: StepState }[] {
  const at =
    job.status === 'failed'
      ? (job.failure?.stage ?? null)
      : (processingStageOrder as readonly string[]).includes(job.status)
        ? (job.status as ProcessingStage)
        : null;
  const index = at ? processingStageOrder.indexOf(at) : -1;
  return processingStageOrder.map((stage, position) => {
    let state: StepState = 'waiting';
    if (job.status === 'succeeded' || position < index) state = 'done';
    else if (position === index)
      state = job.status === 'failed' ? 'failed' : 'current';
    return { stage, state };
  });
}

/** Omissions grouped by participant, keeping each distinct reason once. */
export function groupOmissions(
  job: ProcessingJob,
): { participantId: string; reasons: string[] }[] {
  const groups = new Map<
    string,
    { participantId: string; reasons: string[] }
  >();
  for (const omission of job.omissions) {
    const key = omission.participantId.toLowerCase();
    const group = groups.get(key) ?? {
      participantId: omission.participantId,
      reasons: [],
    };
    if (!group.reasons.includes(omission.reason))
      group.reasons.push(omission.reason);
    groups.set(key, group);
  }
  return [...groups.values()];
}
