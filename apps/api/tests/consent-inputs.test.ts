import { describe, expect, it } from 'vitest';
import { readRecordingConsentChange } from '../src/modules/consent/inputs.js';

describe('a recording consent change from Settings (ADR 037)', () => {
  it('reads a grant with its notice and a withdrawal with an optional time', () => {
    expect(
      readRecordingConsentChange({
        decision: 'granted',
        noticeVersion: 'recording-v2',
      }),
    ).toEqual({ decision: 'granted', noticeVersion: 'recording-v2' });
    expect(readRecordingConsentChange({ decision: 'withdrawn' })).toEqual({
      decision: 'withdrawn',
    });
    // The time is stored in its canonical UTC form.
    expect(
      readRecordingConsentChange({
        decision: 'withdrawn',
        decidedAt: '2026-12-16t10:00:00.5Z',
      }),
    ).toEqual({ decision: 'withdrawn', decidedAt: '2026-12-16T10:00:00.500Z' });
  });

  it.each([
    null,
    [],
    'withdrawn',
    {},
    { decision: 'granted' },
    { decision: 'granted', noticeVersion: '' },
    { decision: 'granted', noticeVersion: 'x'.repeat(65) },
    { decision: 'granted', noticeVersion: 2 },
    { decision: 'declined', noticeVersion: 'recording-v2' },
    { decision: 'withdrawn', noticeVersion: 'recording-v2' },
    { decision: 'withdrawn', decidedAt: '2026-12-16T12:00:00+02:00' },
    { decision: 'withdrawn', decidedAt: null },
    { decision: 'granted', decidedAt: '2026-12-16T10:00:00Z' },
    { decision: 'withdrawn', extra: true },
  ])('refuses %j', (value) => {
    expect(readRecordingConsentChange(value)).toBeUndefined();
  });
});
