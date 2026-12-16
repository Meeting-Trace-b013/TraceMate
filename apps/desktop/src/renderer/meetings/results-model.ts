import type { ProcessingJob, TranscriptSegment } from '@tracemate/contracts';
import { omissionReasonLabel } from './finalize-labels';

/**
 * Pure helpers for the meeting results screen: transcript times, page
 * merging, coverage wording and the words for each part's state.
 */

const two = (value: number) => String(value).padStart(2, '0');

function parts(ms: number) {
  const total = Math.floor(Math.max(0, ms) / 1000);
  return {
    hours: Math.floor(total / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}

/** A meeting-timeline offset as m:ss, or h:mm:ss from the first hour. */
export function formatOffset(ms: number): string {
  const { hours, minutes, seconds } = parts(ms);
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(seconds)}`
    : `${minutes}:${two(seconds)}`;
}

/** The same offset as an ISO 8601 duration, for `<time dateTime>`. */
export function offsetDuration(ms: number): string {
  const { hours, minutes, seconds } = parts(ms);
  const text =
    (hours ? `${hours}H` : '') +
    (minutes ? `${minutes}M` : '') +
    (seconds || (!hours && !minutes) ? `${seconds}S` : '');
  return `PT${text}`;
}

/** The offset in words, for accessible names: "12 minutes 3 seconds". */
export function offsetWords(ms: number): string {
  const { hours, minutes, seconds } = parts(ms);
  const unit = (count: number, name: string) =>
    `${count} ${name}${count === 1 ? '' : 's'}`;
  return [
    hours && unit(hours, 'hour'),
    minutes && unit(minutes, 'minute'),
    (seconds || (!hours && !minutes)) && unit(seconds, 'second'),
  ]
    .filter(Boolean)
    .join(' ');
}

/** Appends a page and drops segments already shown (a repeated page). */
export function mergeSegments(
  shown: readonly TranscriptSegment[],
  page: readonly TranscriptSegment[],
): TranscriptSegment[] {
  const seen = new Set(shown.map((segment) => segment.id.toLowerCase()));
  return [
    ...shown,
    ...page.filter((segment) => !seen.has(segment.id.toLowerCase())),
  ];
}

/**
 * Whether a segment starts a new speaker turn. A continued turn shows its
 * speaker to assistive technology only.
 */
export function startsTurn(
  segment: TranscriptSegment,
  previous: TranscriptSegment | undefined,
): boolean {
  return (
    !previous ||
    previous.participantId.toLowerCase() !== segment.participantId.toLowerCase()
  );
}

export function findSegment(
  segments: readonly TranscriptSegment[],
  id: string,
): TranscriptSegment | undefined {
  const wanted = id.toLowerCase();
  return segments.find((segment) => segment.id.toLowerCase() === wanted);
}

const languageNames: Record<string, string> = {
  ar: 'Arabic',
  en: 'English',
};

/** "Arabic" for `ar` or `ar-EG`; an unknown tag is shown as given. */
export function languageName(tag: string): string {
  return languageNames[tag.split('-')[0]!.toLowerCase()] ?? tag;
}

/**
 * The coverage warning for a partial job, or null when it is complete. It
 * names how many people were left out and how many were processed with
 * missing audio (FIX-04), never who. Only owners and leaders receive those
 * lists (FIX-08); without them the warning says only that audio is missing.
 */
export function coverageWarning(
  job: Pick<ProcessingJob, 'inputCoverage' | 'omissions' | 'partialInputs'>,
): { title: string; text: string } | null {
  if (job.inputCoverage === 'complete') return null;
  if (job.omissions.length === 0 && job.partialInputs.length === 0)
    return {
      title: 'Some audio is missing',
      text: 'Part of the meeting audio was not processed, so some of what was said is not in this transcript or summary. The project owner or leader can see whose audio is missing.',
    };
  const ids = (entries: { participantId: string }[]) =>
    new Set(entries.map((entry) => entry.participantId.toLowerCase()));
  const people = (n: number) =>
    `${n} ${n === 1 ? 'participant' : 'participants'}`;
  // Someone processed with missing audio may also have a session left out:
  // they count once, as processed with missing audio.
  const partial = ids(job.partialInputs);
  const leftOut = job.omissions.filter(
    (entry) => !partial.has(entry.participantId.toLowerCase()),
  );
  const left = ids(leftOut).size;
  const gapped = partial.size;
  const reasons = [...new Set(leftOut.map((entry) => entry.reason))].map(
    omissionReasonLabel,
  );
  const leftText =
    (reasons.length ? `Reason: ${reasons.join(', ')}. ` : '') +
    'What they said is not in this transcript or summary.';
  const gappedText =
    'Parts of their audio never reached the server, so nothing they said in those parts is in this transcript or summary.';
  if (gapped === 0)
    return {
      title: `Processed without ${left === 0 ? 'some recordings' : people(left)}`,
      text: leftText,
    };
  if (left === 0)
    return {
      title: `Audio is missing for ${people(gapped)}`,
      text: gappedText,
    };
  return {
    title: `Processed without ${people(left)}, and with missing audio for ${people(gapped)}`,
    text: `${leftText} ${gappedText}`,
  };
}

export type PartName = 'summary' | 'transcript';

const partNames: Record<PartName, string> = {
  summary: 'summary',
  transcript: 'transcript',
};

/** Why a part has no content, in words that fit the job's state. */
export function notReadyText(
  part: PartName,
  status: ProcessingJob['status'],
): { title: string; text: string } {
  const name = partNames[part];
  if (status === 'failed')
    return {
      title: `No ${name} for this meeting`,
      text: `Processing failed before the ${name} was produced.`,
    };
  if (status === 'cancelled')
    return {
      title: `No ${name} for this meeting`,
      text: `Processing was cancelled before the ${name} was produced.`,
    };
  return {
    title: `The ${name} is not ready`,
    text: `The server has not finished the ${name}. Refresh in a moment.`,
  };
}

export const unavailableText = {
  title: 'This server does not provide meeting results yet',
  text: 'Processing has finished, but the TraceMate API in use cannot return transcripts or summaries. Results will appear here once the server supports them.',
};

export function partUnavailableText(part: PartName) {
  return {
    title: `This server does not provide the ${partNames[part]} yet`,
    text: 'The rest of the results are shown where the server provides them.',
  };
}
