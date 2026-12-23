import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  noticeKind,
  UnknownMuteNotice,
  unknownLines,
} from '../src/renderer/components/UnknownMuteNotice';
import type {
  MuteCheckStatus,
  RecordingPolicySnapshot,
} from '../src/recording-policy';

function check(
  over: Partial<MuteCheckStatus> & { state?: 'unknown' | 'unmuted' | 'muted' },
): MuteCheckStatus {
  const state = over.state ?? 'unknown';
  return {
    detectorId: over.detectorId ?? 'zoom',
    kind: over.kind ?? 'desktop-meeting-app',
    label: over.label ?? 'Zoom desktop',
    verdict:
      over.verdict ??
      (state === 'unmuted'
        ? 'pass'
        : state === 'muted'
          ? 'block'
          : 'allow-unknown'),
    observation: {
      state,
      basis: state === 'unknown' ? 'unavailable' : 'reported',
      reason: 'Zoom is not running.',
      observedAt: 1,
      controlText: 'Unmute my audio',
    },
  };
}

/** Recording, with the Zoom check unknown. */
function policy(
  over: Partial<RecordingPolicySnapshot> = {},
  decision: Partial<RecordingPolicySnapshot['decision']> = {},
): RecordingPolicySnapshot {
  return {
    consent: 'granted',
    manual: 'active',
    checks: [check({})],
    checking: false,
    decidedAt: 1,
    ...over,
    decision: {
      state: 'recording',
      pauseReason: null,
      blockers: [],
      allowedUnknown: ['zoom'],
      meetingAppCheckMissing: false,
      ...decision,
    },
  };
}

const html = (snapshot: RecordingPolicySnapshot | null) =>
  renderToStaticMarkup(<UnknownMuteNotice policy={snapshot} />);

describe('unknown mute notice (ADR 042)', () => {
  it('says recording continues, names each unknown check and offers no override', () => {
    const markup = html(policy());
    expect(noticeKind(policy())).toBe('unknown');
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('role="alert"');
    expect(markup).not.toContain('tabindex');
    expect(markup).toContain(
      'Recording continues while some checks are unavailable.',
    );
    expect(markup).toContain(
      'Zoom desktop cannot be read. Zoom is not running.',
    );
    expect(markup).toContain('Use Privacy stop');
    expect(markup).not.toContain('<button');
    expect(markup).not.toMatch(/record anyway|override|Strict/iu);
  });

  it('never shows the control text it read', () => {
    expect(html(policy())).not.toContain('Unmute my audio');
  });

  it('names a missing meeting-app check plainly, even when every other check is known', () => {
    const snapshot = policy(
      {
        checks: [
          check({
            detectorId: 'os-mic',
            kind: 'system-microphone',
            label: 'Windows microphone',
            state: 'unmuted',
          }),
        ],
      },
      { allowedUnknown: [], meetingAppCheckMissing: true },
    );
    expect(noticeKind(snapshot)).toBe('unknown');
    expect(unknownLines(snapshot)).toEqual([
      'Meeting app check is not available on this computer, so TraceMate cannot see the meeting’s own mute button.',
    ]);
  });

  it('is a quiet status while checks are still starting', () => {
    const markup = html(policy({ checking: true }));
    expect(markup).toContain('data-notice="checking"');
    expect(markup).toContain('Checking whether your microphone is muted…');
    expect(markup).not.toContain('Recording continues');
  });

  it('shows nothing when every check is known and a meeting-app check exists', () => {
    const snapshot = policy(
      { checks: [check({ state: 'unmuted' })] },
      { allowedUnknown: [] },
    );
    expect(noticeKind(snapshot)).toBe('none');
    expect(html(snapshot)).toBe('');
  });

  it('shows nothing while a mute, missing consent or Stop holds recording', () => {
    const muted = policy(
      { checks: [check({ state: 'muted' }), check({ detectorId: 'meet' })] },
      {
        state: 'paused',
        pauseReason: 'mute_detected',
        blockers: [{ kind: 'muted', detectorId: 'zoom' }],
        allowedUnknown: ['meet'],
      },
    );
    const noConsent = policy(
      { consent: 'withdrawn' },
      {
        state: 'idle',
        blockers: [{ kind: 'consent', consent: 'withdrawn' }],
      },
    );
    const stopped = policy(
      { manual: 'stopped' },
      { state: 'idle', blockers: [{ kind: 'manual-stop' }] },
    );
    for (const snapshot of [muted, noConsent, stopped, null]) {
      expect(noticeKind(snapshot)).toBe('none');
      expect(html(snapshot)).toBe('');
    }
  });
});
