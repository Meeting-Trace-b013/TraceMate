import type {
  MeetingRecordingCoverage,
  MissingAudioInterval,
  ProcessingJob,
  ProcessingPartialInput,
  ProcessingStage,
  RecordingSessionCoverage,
  SequenceRange,
} from '@tracemate/contracts';

/**
 * Finalize & process eligibility for the Host's screen (Task 3.21). This is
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
  /** Everyone who consented stayed muted, so there is nothing to process. */
  | { kind: 'nobody-recorded' }
  /** No expected participant has usable audio, so even a partial job is refused. */
  | { kind: 'no-complete' }
  /** Some missing or incomplete participants have no choice yet: they wait. */
  | { kind: 'blocked'; undecided: string[] }
  /** Every outstanding participant is left out, so nothing would be processed. */
  | { kind: 'nothing-included' }
  /** Every expected recording is in. */
  | { kind: 'ready-complete' }
  /** Every outstanding participant is left out or processed with what arrived. */
  | { kind: 'ready-partial'; omitted: string[]; available: string[] }
  /** Coverage is complete but the server says Finalize is not available. */
  | { kind: 'unavailable' };

/**
 * What the Host chose for one outstanding participant (FIX-04). Waiting for
 * the remaining uploads is the default, so it is never stored.
 */
export type ParticipantChoice = 'wait' | 'available' | 'omit';

/** The choices that are not "wait", keyed by lower-case participant ID. */
export type FinalizeChoices = ReadonlyMap<string, 'available' | 'omit'>;

/** A name that is not on the participant list still gets a row. */
export const unnamedParticipant = 'Participant';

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

/**
 * Who joined but recorded nothing, by name. Their own desktop said that the
 * microphone stayed muted, so nothing is missing and nobody waits for them.
 */
export function silentParticipants(
  coverage: MeetingRecordingCoverage,
  names: Readonly<Record<string, string>>,
): { participantId: string; name: string }[] {
  return (coverage.noAudioParticipantIds ?? [])
    .map((participantId) => ({
      participantId,
      name: names[participantId.toLowerCase()] ?? unnamedParticipant,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The participants who are missing or incomplete, in coverage order. */
export function outstandingIds(coverage: MeetingRecordingCoverage): string[] {
  return coverage.expectedParticipants
    .filter((entry) => entry.uploadStatus !== 'complete')
    .map((entry) => entry.participantId);
}

/**
 * A session the server can process with the chunks it has (FIX-04): some audio
 * arrived and it was not recorded under an earlier consent decision. The
 * server rechecks consent and quarantine, and its answer wins.
 */
export function isUsableSession(session: RecordingSessionCoverage): boolean {
  if (session.receivedChunkCount === 0) return false;
  return !(
    session.uploadStatus === 'incomplete' &&
    session.expectedChunkCount !== null &&
    session.missingSequenceRanges.length === 0
  );
}

/** An outstanding participant with at least one session worth processing. */
export function hasUsableAudio(
  entry: Pick<CoverageRow, 'uploadStatus' | 'sessions'>,
): boolean {
  return (
    entry.uploadStatus === 'incomplete' &&
    (entry.sessions as RecordingSessionCoverage[]).some(isUsableSession)
  );
}

/** The stored choice for a participant, in any letter case. */
export function choiceOf(
  choices: FinalizeChoices,
  participantId: string,
): ParticipantChoice {
  return choices.get(participantId.toLowerCase()) ?? 'wait';
}

/**
 * Keeps only the choices that still apply, in coverage order. After a refresh,
 * a participant whose upload completed drops out of the choice by itself, and
 * "process available audio" is kept only while some audio can be used.
 */
export function effectiveChoices(
  coverage: MeetingRecordingCoverage,
  choices: FinalizeChoices,
): { omitted: string[]; available: string[] } {
  const omitted: string[] = [];
  const available: string[] = [];
  for (const entry of coverage.expectedParticipants) {
    if (entry.uploadStatus === 'complete') continue;
    const choice = choiceOf(choices, entry.participantId);
    if (choice === 'omit') omitted.push(entry.participantId);
    else if (choice === 'available' && hasUsableAudio(entry))
      available.push(entry.participantId);
  }
  return { omitted, available };
}

export function assessFinalization(
  coverage: MeetingRecordingCoverage,
  choices: FinalizeChoices,
): Readiness {
  if (coverage.meetingStatus !== 'ended') return { kind: 'not-ended' };
  const expected = coverage.expectedParticipants;
  if (expected.length === 0)
    return {
      kind: coverage.noAudioParticipantIds?.length
        ? 'nobody-recorded'
        : 'nobody-expected',
    };
  const complete = expected.some((entry) => entry.uploadStatus === 'complete');
  if (!complete && !expected.some(hasUsableAudio))
    return { kind: 'no-complete' };
  const outstanding = outstandingIds(coverage);
  if (outstanding.length === 0)
    return coverage.eligibleForFinalization
      ? { kind: 'ready-complete' }
      : { kind: 'unavailable' };
  const { omitted, available } = effectiveChoices(coverage, choices);
  const undecided = outstanding.filter(
    (id) => !omitted.includes(id) && !available.includes(id),
  );
  if (undecided.length) return { kind: 'blocked', undecided };
  if (!complete && available.length === 0) return { kind: 'nothing-included' };
  return { kind: 'ready-partial', omitted, available };
}

/** The key for one choice, so a changed choice gets a new key. */
export function finalizeChoiceKey(
  omitted: readonly string[],
  available: readonly string[],
): string {
  const key = (ids: readonly string[]) =>
    ids
      .map((id) => id.toLowerCase())
      .sort()
      .join(',');
  return `omit:${key(omitted)};available:${key(available)}`;
}

/** How many chunks a session is known to miss, or null while it is unsealed. */
export function missingChunkCount(
  session: RecordingSessionCoverage,
): number | null {
  if (session.expectedChunkCount === null) return null;
  return Math.max(session.expectedChunkCount - session.receivedChunkCount, 0);
}

/**
 * What processing with the received audio means for one participant, from
 * their usable sessions: "7 of 10 chunks received · 3 missing".
 */
export function availableAudioDetail(row: CoverageRow): string {
  const usable = row.sessions.filter(isUsableSession);
  const received = usable.reduce((sum, s) => sum + s.receivedChunkCount, 0);
  if (usable.some((session) => session.expectedChunkCount === null))
    return `${received} ${received === 1 ? 'chunk' : 'chunks'} received · total not known yet`;
  const expected = usable.reduce((sum, s) => sum + s.expectedChunkCount!, 0);
  const missing = usable.reduce((sum, s) => sum + missingChunkCount(s)!, 0);
  return `${received} of ${expected} chunks received · ${missing} missing`;
}

/** A time on the recording's own clock, from its first chunk: m:ss or h:mm:ss. */
export function recordingTime(offsetMs: number): string {
  const total = Math.max(Math.floor(offsetMs / 1000), 0);
  const seconds = String(total % 60).padStart(2, '0');
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

function intervalText({ startOffsetMs, endOffsetMs }: MissingAudioInterval) {
  return endOffsetMs === null
    ? `from ${recordingTime(startOffsetMs)} to the end`
    : `${recordingTime(startOffsetMs)}–${recordingTime(endOffsetMs)}`;
}

/** What a job lacks of one session it processed with missing audio. */
export function partialInputDetail(input: ProcessingPartialInput): string {
  const included = input.includedChunkCount;
  const counted =
    input.expectedChunkCount === null
      ? `${included} ${included === 1 ? 'chunk' : 'chunks'} processed`
      : `${included} of ${input.expectedChunkCount} chunks processed`;
  const gaps = input.missingIntervals.map(intervalText);
  if (gaps.length) return `${counted} · no audio ${gaps.join(', ')}`;
  return input.expectedChunkCount === null
    ? `${counted} · the end of the recording may be missing`
    : counted;
}

/**
 * Partial inputs grouped by participant, in the job's order. A participant
 * processed with missing audio may also have a session that could not be
 * used, which the job lists as an omission: it is noted here instead.
 */
export function groupPartialInputs(
  job: Pick<ProcessingJob, 'partialInputs' | 'omissions'>,
): { participantId: string; details: string[] }[] {
  const groups = new Map<
    string,
    { participantId: string; details: string[] }
  >();
  for (const input of job.partialInputs) {
    const key = input.participantId.toLowerCase();
    const group = groups.get(key) ?? {
      participantId: input.participantId,
      details: [],
    };
    group.details.push(partialInputDetail(input));
    groups.set(key, group);
  }
  for (const [key, group] of groups) {
    const unused = job.omissions.filter(
      (entry) => entry.participantId.toLowerCase() === key,
    ).length;
    if (unused)
      group.details.push(
        `${unused} other ${unused === 1 ? 'session' : 'sessions'} could not be used`,
      );
  }
  return [...groups.values()];
}

/** Omissions grouped by participant, without those processed with missing audio. */
export function leftOutGroups(
  job: ProcessingJob,
): { participantId: string; reasons: string[] }[] {
  const partial = new Set(
    job.partialInputs.map((input) => input.participantId.toLowerCase()),
  );
  return groupOmissions(job).filter(
    (group) => !partial.has(group.participantId.toLowerCase()),
  );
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
