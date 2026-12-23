import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  noticeKind,
  UnknownMuteNotice,
  unknownLines,
} from '../src/renderer/components/UnknownMuteNotice';
import type {
  MuteCheckStatus,
  RecordingBlocker,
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
    verdict: over.verdict ?? (state === 'unmuted' ? 'pass' : 'block'),
    observation: {
      state,
      basis: state === 'unknown' ? 'unavailable' : 'reported',
      reason: 'Zoom is not running.',
      observedAt: 1,
      controlText: 'Unmute my audio',
    },
  };
}

function policy(
  over: Partial<RecordingPolicySnapshot> = {},
): RecordingPolicySnapshot {
  const blockers: RecordingBlocker[] = [
    { kind: 'unknown', detectorId: 'zoom' },
  ];
  return {
    mode: 'strict',
    consent: 'granted',
    manual: 'active',
    checks: [check({})],
    override: null,
    checking: false,
    decidedAt: 1,
    decision: {
      state: 'paused',
      pauseReason: 'mute_unavailable',
      blockers,
      allowedUnknown: [],
      meetingAppCheckMissing: false,
    },
    ...over,
  };
}

function html(snapshot: RecordingPolicySnapshot | null) {
  return renderToStaticMarkup(
    <UnknownMuteNotice
      policy={snapshot}
      sessionId="9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"
      onOverride={vi.fn(async () => ({ ok: true as const, value: null }))}
    />,
  );
}

describe('unknown mute notice', () => {
  it('Strict unknown: explains what is unknown and what will happen, with the one choice', () => {
    const markup = html(policy());
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('tabindex="-1"');
    expect(markup).toContain('Recording is paused');
    expect(markup).toContain(
      'Zoom desktop cannot be read. Zoom is not running.',
    );
    expect(markup).toContain('I’m unmuted, record anyway');
    // FR-040: no Stay paused. Recording is already paused, and a manual
    // pause could only be lifted by a Resume that no longer exists.
    expect(markup).not.toContain('Stay paused');
    expect(markup.match(/<button/gu)).toHaveLength(1);
    expect(markup).toContain(
      'Recording stays paused until the checks show you are unmuted',
    );
    expect(markup).toContain('ends if a check reports mute');
    expect(markup).toContain('if you use Privacy stop');
    // The exact control text stays out of the notice.
    expect(markup).not.toContain('Unmute my audio');
  });

  it('explains the unknown check without offering an override in a fail-closed session', () => {
    const markup = html(policy({ unknownOverrideDisabled: true }));
    expect(markup).toContain('Zoom desktop cannot be read.');
    expect(markup).toContain('Recording stays paused');
    expect(markup).not.toContain('record anyway');
    expect(markup).not.toContain('<button');
  });

  it('Strict: a missing meeting-app check is named plainly', () => {
    const snapshot = policy({
      checks: [
        check({
          detectorId: 'os-mic',
          kind: 'system-microphone',
          state: 'unmuted',
        }),
      ],
    });
    snapshot.decision.blockers = [{ kind: 'meeting-app-check-missing' }];
    snapshot.decision.meetingAppCheckMissing = true;
    expect(unknownLines(snapshot)).toEqual([
      expect.stringContaining('Meeting app check is not available'),
    ]);
    expect(html(snapshot)).toContain('I’m unmuted, record anyway');
  });

  it('Strict still checking: a quiet status with no warning and no override', () => {
    const markup = html(policy({ checking: true }));
    expect(markup).toContain('Checking whether your microphone is muted');
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('record anyway');
    expect(markup).not.toContain('role="alert"');
  });

  it('override active: a persistent, non-colour indicator and an End override button', () => {
    const markup = html(
      policy({
        override: {
          startedAt: 1,
          checks: [{ detectorId: 'zoom', basis: 'unavailable' }],
          coversMissingMeetingApp: false,
        },
        checks: [check({ verdict: 'overridden' })],
        decision: {
          state: 'recording',
          pauseReason: null,
          blockers: [],
          allowedUnknown: [],
          meetingAppCheckMissing: false,
        },
      }),
    );
    expect(markup).toContain('Override on.');
    expect(markup).toContain('End override');
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('record anyway');
  });

  it('Default: discloses the unknown checks that still record, with no override', () => {
    const markup = html(
      policy({
        mode: 'default',
        checks: [check({ verdict: 'allow-unknown' })],
        decision: {
          state: 'recording',
          pauseReason: null,
          blockers: [],
          allowedUnknown: ['zoom'],
          meetingAppCheckMissing: false,
        },
      }),
    );
    expect(markup).toContain(
      'Recording continues while some checks are unavailable',
    );
    expect(markup).toContain('Zoom desktop cannot be read');
    expect(markup).toContain('your audio may still be saved here');
    expect(markup).not.toContain('record anyway');
    expect(markup).not.toContain('button');
  });

  it('Default does not disclose unknown checks while they are only starting', () => {
    const snapshot = policy({
      mode: 'default',
      checking: true,
      checks: [check({ verdict: 'allow-unknown' })],
      decision: {
        state: 'recording',
        pauseReason: null,
        blockers: [],
        allowedUnknown: ['zoom'],
        meetingAppCheckMissing: false,
      },
    });
    expect(noticeKind(snapshot)).toBe('checking');
    expect(html(snapshot)).not.toContain('Recording continues while');
  });

  it('never offers the override for a detected mute, consent or Stop', () => {
    const base = policy();
    expect(
      noticeKind({
        ...base,
        decision: {
          ...base.decision,
          blockers: [
            { kind: 'muted', detectorId: 'os-mic' },
            ...base.decision.blockers,
          ],
        },
      }),
    ).toBe('none');
    expect(noticeKind({ ...base, manual: 'stopped' })).toBe('none');
    expect(
      noticeKind({
        ...base,
        consent: 'withdrawn',
        decision: { ...base.decision, state: 'idle' },
      }),
    ).toBe('none');
    expect(noticeKind(null)).toBe('none');
    expect(html(null)).toBe('');
  });

  it('shows nothing in Default when nothing is unknown', () => {
    expect(
      noticeKind(
        policy({
          mode: 'default',
          decision: {
            state: 'recording',
            pauseReason: null,
            blockers: [],
            allowedUnknown: [],
            meetingAppCheckMissing: false,
          },
        }),
      ),
    ).toBe('none');
  });
});
