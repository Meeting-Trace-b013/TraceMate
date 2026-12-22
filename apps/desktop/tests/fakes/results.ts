import type { MeetingSummary, TranscriptSegment } from '@tracemate/contracts';
import { jobId, meetingId, otherParticipantId, participantId } from './api';

/**
 * SYNTHETIC TEST FIXTURES. Invented names and lines for automated tests of the
 * meeting results screen. They are not real meeting results and never ship in
 * the app: the transcript and summary read routes are not implemented by the
 * API yet (OpenAPI status `proposed`).
 */

export function segmentId(index: number): string {
  return `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`;
}

export function segment(
  index: number,
  overrides: Partial<TranscriptSegment> = {},
): TranscriptSegment {
  return {
    id: segmentId(index),
    meetingId,
    processingJobId: jobId,
    participantId: index % 2 ? otherParticipantId : participantId,
    startMs: index * 4_000,
    endMs: index * 4_000 + 3_500,
    clockUncertaintyMs: 40,
    speakerName: index % 2 ? 'Omar (synthetic)' : 'منى (تجريبي)',
    originalText: `Synthetic line ${index}`,
    text: `Synthetic line ${index}`,
    languageTag: 'en',
    revision: 1,
    ...overrides,
  };
}

export function summaryFixture(
  overrides: Partial<MeetingSummary> = {},
): MeetingSummary {
  return {
    meetingId,
    processingJobId: jobId,
    inputCoverage: 'complete',
    omissions: [],
    approvedItemCount: 0,
    summary: 'Synthetic overview: the team reviewed the demo plan.',
    topics: [
      {
        title: 'Demo plan',
        summary: 'Synthetic topic summary.',
        evidenceSegmentIds: [segmentId(0), segmentId(1)],
      },
    ],
    nextSteps: [
      {
        text: 'Share the build (synthetic).',
        evidenceSegmentIds: [segmentId(2)],
      },
    ],
    languageTag: 'en',
    availableLanguages: ['ar', 'en'],
    ...overrides,
  };
}
