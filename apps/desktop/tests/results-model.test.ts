import { describe, expect, it } from 'vitest';
import {
  coverageWarning,
  formatOffset,
  languageName,
  mergeSegments,
  notReadyText,
  offsetDuration,
  offsetWords,
  startsTurn,
} from '../src/renderer/meetings/results-model';
import { otherParticipantId, participantId } from './fakes/api';
import { segment } from './fakes/results';

describe('meeting results model', () => {
  it('formats meeting-timeline offsets for display, markup and speech', () => {
    expect(formatOffset(0)).toBe('0:00');
    expect(formatOffset(63_999)).toBe('1:03');
    expect(formatOffset(3_723_000)).toBe('1:02:03');
    expect(offsetDuration(0)).toBe('PT0S');
    expect(offsetDuration(723_000)).toBe('PT12M3S');
    expect(offsetDuration(3_600_000)).toBe('PT1H');
    expect(offsetWords(61_000)).toBe('1 minute 1 second');
    expect(offsetWords(7_200_000)).toBe('2 hours');
    expect(offsetWords(0)).toBe('0 seconds');
  });

  it('appends pages without repeating segments already shown', () => {
    const merged = mergeSegments(
      [segment(0), segment(1)],
      [segment(1), segment(2)],
    );
    expect(merged.map((item) => item.id)).toEqual(
      [0, 1, 2].map((index) => segment(index).id),
    );
  });

  it('starts a new turn only when the speaker changes', () => {
    const first = segment(0, { participantId });
    const same = segment(2, { participantId: participantId.toUpperCase() });
    const other = segment(1, { participantId: otherParticipantId });
    expect(startsTurn(first, undefined)).toBe(true);
    expect(startsTurn(same, first)).toBe(false);
    expect(startsTurn(other, same)).toBe(true);
  });

  it('names languages and keeps an unknown tag as given', () => {
    expect(languageName('ar')).toBe('Arabic');
    expect(languageName('en-GB')).toBe('English');
    expect(languageName('fr')).toBe('fr');
  });

  it('warns about partial coverage with distinct people and reasons', () => {
    expect(
      coverageWarning({
        inputCoverage: 'complete',
        omissions: [],
        partialInputs: [],
      }),
    ).toBeNull();
    expect(
      coverageWarning({
        inputCoverage: 'partial',
        omissions: [
          { participantId, sessionId: null, reason: 'no_audio' },
          {
            participantId: participantId.toUpperCase(),
            sessionId: null,
            reason: 'no_audio',
          },
          {
            participantId: otherParticipantId,
            sessionId: null,
            reason: 'participant_omitted',
          },
        ],
        partialInputs: [],
      }),
    ).toEqual({
      title: 'Processed without 2 participants',
      text: 'Reason: no recording received, left out by choice. What they said is not in this transcript or summary.',
    });
  });

  it('warns without counts when the lists are withheld (FIX-08)', () => {
    // Everyone but the current Meeting Host gets a partial job without the
    // lists (ADR 040), so the warning names who can see them.
    expect(
      coverageWarning({
        inputCoverage: 'partial',
        omissions: [],
        partialInputs: [],
      }),
    ).toEqual({
      title: 'Some audio is missing',
      text: 'Part of the meeting audio was not processed, so some of what was said is not in this transcript or summary. The Host can see whose audio is missing.',
    });
  });

  it('says how many people have missing audio, never who (FIX-04)', () => {
    const gap = {
      participantId: otherParticipantId,
      sessionId: 'session',
      includedChunkCount: 3,
      expectedChunkCount: 4,
      missingSequenceRanges: [{ first: 1, last: 1 }],
      missingIntervals: [{ startOffsetMs: 10_000, endOffsetMs: 20_000 }],
    };
    const gapsOnly = coverageWarning({
      inputCoverage: 'partial',
      omissions: [],
      // Two sessions of one participant count once.
      partialInputs: [gap, { ...gap, sessionId: 'second' }],
    });
    expect(gapsOnly).toEqual({
      title: 'Audio is missing for 1 participant',
      text: 'Parts of their audio never reached the server, so nothing they said in those parts is in this transcript or summary.',
    });
    expect(JSON.stringify(gapsOnly)).not.toContain(otherParticipantId);
    expect(
      coverageWarning({
        inputCoverage: 'partial',
        omissions: [{ participantId, sessionId: null, reason: 'no_audio' }],
        partialInputs: [gap],
      })?.title,
    ).toBe(
      'Processed without 1 participant, and with missing audio for 1 participant',
    );
    // A person with a gap and a left-out session counts once.
    expect(
      coverageWarning({
        inputCoverage: 'partial',
        omissions: [
          {
            participantId: otherParticipantId,
            sessionId: 'first',
            reason: 'participant_omitted',
          },
        ],
        partialInputs: [gap],
      })?.title,
    ).toBe('Audio is missing for 1 participant');
  });

  it('explains a missing part by the job state', () => {
    expect(notReadyText('summary', 'failed').text).toBe(
      'Processing failed before the summary was produced.',
    );
    expect(notReadyText('transcript', 'succeeded').title).toBe(
      'The transcript is not ready',
    );
  });
});
