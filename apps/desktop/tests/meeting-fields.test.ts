import { describe, expect, it } from 'vitest';
import {
  laterMeeting,
  meetingWhen,
  validateMeetingTitle,
  withStatus,
} from '../src/renderer/meetings/meeting-fields';
import { meeting } from './fakes/api';

describe('meeting fields', () => {
  it('validates titles the way the API does, with a desktop length limit', () => {
    expect(validateMeetingTitle('   ')).toBe('Enter a meeting title.');
    expect(validateMeetingTitle('a\u0007b')).toBe(
      'Remove control or invalid characters from the title.',
    );
    expect(validateMeetingTitle('\ud800')).toBe(
      'Remove control or invalid characters from the title.',
    );
    // Counted in characters, so Arabic and emoji are not penalised.
    expect(validateMeetingTitle('م'.repeat(200))).toBeUndefined();
    expect(validateMeetingTitle('😀'.repeat(200))).toBeUndefined();
    expect(validateMeetingTitle('x'.repeat(201))).toBe(
      'Use 200 characters or fewer.',
    );
  });

  it('only moves a meeting forward and keeps timestamps a later read omits', () => {
    const scheduled = meeting({ status: 'scheduled', startedAt: null });
    const started = meeting();
    const ended = meeting({
      status: 'ended',
      endedAt: '2026-12-06T12:00:00.000Z',
    });
    expect(laterMeeting(ended, started)).toBe(ended);
    expect(laterMeeting(started, scheduled)).toBe(started);
    expect(laterMeeting(scheduled, ended)).toBe(ended);
    expect(
      laterMeeting(started, { ...started, title: 'Renamed', startedAt: null }),
    ).toEqual({ ...started, title: 'Renamed' });
    expect(withStatus(started, 'scheduled')).toBe(started);
    expect(withStatus(started, 'ended').status).toBe('ended');
  });

  it('describes when a meeting happens in its current state', () => {
    const now = Date.parse('2026-12-06T12:00:00.000Z');
    expect(meetingWhen(meeting(), now)).toMatch(/^Started /u);
    expect(meetingWhen(meeting({ startedAt: null }), now)).toBe('');
    expect(
      meetingWhen(
        meeting({ status: 'scheduled', startsAt: '2026-12-07T09:00:00.000Z' }),
        now,
      ),
    ).toMatch(/^Starts /u);
    expect(
      meetingWhen(
        meeting({ status: 'scheduled', startsAt: '2026-12-05T09:00:00.000Z' }),
        now,
      ),
    ).toMatch(/^Was due /u);
    const endedWhen = meetingWhen(
      meeting({ status: 'ended', endedAt: '2026-12-06T11:30:00.000Z' }),
      now,
    );
    expect(endedWhen).not.toMatch(/Scheduled|Ended/u);
    expect(endedWhen).not.toBe('');
  });
});
