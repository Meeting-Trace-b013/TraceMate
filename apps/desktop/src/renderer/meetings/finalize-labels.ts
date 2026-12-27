import type { ProcessingJob, ProcessingStage } from '@tracemate/contracts';
import type { Readiness, StepState, UploadState } from './finalize-model';

/** Product words for Finalize & process (Task 3.21). Sentence case. */

export const uploadStateLabels: Record<UploadState, string> = {
  complete: 'All received',
  incomplete: 'Incomplete',
  missing: 'No recording received',
};

export const uploadStateTones: Record<
  UploadState,
  'success' | 'warning' | 'danger'
> = {
  complete: 'success',
  incomplete: 'warning',
  missing: 'danger',
};

export const stageLabels: Record<ProcessingStage, string> = {
  preparing: 'Preparing audio',
  transcribing: 'Transcribing',
  synchronizing: 'Aligning tracks',
  extracting: 'Extracting items',
  summarizing: 'Writing the summary',
  validating: 'Checking evidence',
};

export const stepStateLabels: Record<StepState, string> = {
  done: 'Done',
  current: 'In progress',
  failed: 'Failed',
  waiting: 'Waiting',
};

export function jobStatusLabel(status: ProcessingJob['status']): string {
  switch (status) {
    case 'queued':
      return 'Waiting for a processing worker';
    case 'succeeded':
      return 'Processing complete';
    case 'failed':
      return 'Processing failed';
    case 'cancelled':
      return 'Processing cancelled';
    default:
      return stageLabels[status];
  }
}

export function jobStatusTone(
  status: ProcessingJob['status'],
): 'neutral' | 'success' | 'warning' | 'danger' {
  if (status === 'succeeded') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'cancelled') return 'warning';
  return 'neutral';
}

/** What a retry of a failed job does, by the stage that failed. */
export function retryHelp(stage: ProcessingStage | undefined): string {
  return stage === 'extracting' ||
    stage === 'summarizing' ||
    stage === 'validating'
    ? 'Retrying keeps the saved transcript and continues from the step that failed.'
    : 'Retrying continues from the step that failed. The recordings are read again, so this can take a while.';
}

const omissionReasonLabels: Record<string, string> = {
  no_audio: 'no recording received',
  unfinished_session: 'recording not finished',
  missing_chunks: 'missing chunks',
  participant_omitted: 'left out by choice',
};

/** A reason this desktop does not know still reads as "left out". */
export function omissionReasonLabel(reason: string): string {
  return omissionReasonLabels[reason] ?? 'left out';
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** What the readiness notice says, and whether it blocks. */
export function readinessText(
  readiness: Readiness,
  missing: number,
  incomplete: number,
): { tone: 'info' | 'warning' | 'success'; title: string; text: string } {
  switch (readiness.kind) {
    case 'not-ended':
      return {
        tone: 'info',
        title: 'The meeting has not ended',
        text: 'End the meeting first. Laptops finish uploading after it ends, and processing can only start then.',
      };
    case 'nobody-expected':
      return {
        tone: 'warning',
        title: 'No recordings to process',
        text: 'Nobody agreed to be recorded in this meeting, so there is nothing to process.',
      };
    case 'nobody-recorded':
      return {
        tone: 'info',
        title: 'No audio was recorded',
        text: 'Everyone who agreed to be recorded stayed muted, so there is nothing to process.',
      };
    case 'no-complete':
      return {
        tone: 'warning',
        title: 'No complete recording yet',
        text: 'At least one recording with audio on the server is needed. Wait for the uploads to finish, then refresh.',
      };
    case 'blocked': {
      const parts = [
        missing &&
          plural(missing, 'recording is missing', 'recordings are missing'),
        incomplete &&
          plural(
            incomplete,
            'recording is incomplete',
            'recordings are incomplete',
          ),
      ].filter(Boolean);
      return {
        tone: 'warning',
        title: `${parts.join(' and ')}`,
        text: 'Wait for the uploads to finish and refresh, process the audio that arrived, or leave those participants out. Nobody is processed with missing audio or left out unless you choose it.',
      };
    }
    case 'nothing-included':
      return {
        tone: 'warning',
        title: 'No recording would be processed',
        text: 'Process the audio that arrived for at least one participant, or wait for the uploads to finish.',
      };
    case 'ready-complete':
      return {
        tone: 'success',
        title: 'All expected recordings are in',
        text: 'The meeting is ready to process.',
      };
    case 'ready-partial': {
      const { omitted, available } = readiness;
      const without = `without ${plural(omitted.length, 'participant', 'participants')}`;
      const incomplete = plural(
        available.length,
        'incomplete recording',
        'incomplete recordings',
      );
      if (!available.length)
        return {
          tone: 'warning',
          title: `Ready ${without}`,
          text: 'Their recordings will not be processed. You will confirm this before processing starts.',
        };
      return {
        tone: 'warning',
        title: omitted.length
          ? `Ready with ${incomplete} and ${without}`
          : `Ready with ${incomplete}`,
        text: 'Only the audio that reached the server is processed, and the missing parts stay missing. You will confirm this before processing starts.',
      };
    }
    case 'unavailable':
      return {
        tone: 'warning',
        title: 'Processing is not available',
        text: 'The server does not accept this meeting for processing right now. Refresh to check again.',
      };
  }
}
