import { describe, expect, it } from 'vitest';
import {
  canManageMeetings,
  canStartMeetings,
  defaultSchedule,
  laterMeeting,
  meetingWhen,
  scheduledStart,
  validateMeetingTitle,
  withStatus,
} from '../src/renderer/meetings/meeting-fields';
import { meeting } from './fakes/api';

describe('meeting fields', () => {
  it('limits meeting management to owners and leaders (ADR 014)', () => {
    expect(
      (['owner', 'leader', 'reviewer', 'member', null] as const).map(
        canManageMeetings,
      ),
    ).toEqual([true, true, false, false, false]);
  });

  it('lets only the leader start a meeting (ADR 014 meetings.start, FIX-05)', () => {
    expect(
      (['owner', 'leader', 'reviewer', 'member', null] as const).map(
        canStartMeetings,
      ),
    ).toEqual([false, true, false, false, false]);
  });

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

  it('suggests the next half hour on this computer’s clock', () => {
    expect(defaultSchedule(new Date(2026, 11, 13, 9, 10, 42))).toEqual({
      date: '2026-12-13',
      time: '09:30',
    });
    expect(defaultSchedule(new Date(2026, 11, 31, 23, 45))).toEqual({
      date: '2027-01-01',
      time: '00:00',
    });
  });

  it('converts local fields to the canonical UTC timestamp', () => {
    expect(scheduledStart('2090-03-04', '09:30')).toEqual({
      startsAt: new Date(2090, 2, 4, 9, 30).toISOString(),
    });
    expect(scheduledStart('', '09:30').error?.field).toBe('date');
    expect(scheduledStart('2090-03-04', '').error?.field).toBe('time');
    expect(scheduledStart('2090-3-4', '09:30').error?.field).toBe('date');
    expect(scheduledStart('2090-03-04', '9am').error?.field).toBe('time');
    expect(scheduledStart('2090-02-30', '09:30').error?.field).toBe('date');
    expect(scheduledStart('2090-03-04', '24:00').error?.field).toBe('time');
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
