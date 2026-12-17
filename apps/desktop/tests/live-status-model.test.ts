import type {
  MeetingParticipant,
  PauseReason,
  RecorderPresence,
} from '@tracemate/contracts';
import { describe, expect, it } from 'vitest';
import {
  sortLiveStatusRows,
  summarizeLiveStatus,
  toLiveStatusRow,
} from '../src/live-status';
import {
  isListedParticipant,
  isListedParticipantPage,
  isMeetingParticipant,
  isRecorderPresence,
} from '../src/main/api-validation';
import {
  canSeeLiveStatus,
  conferenceAppLabel,
  consentLabels,
  pauseReasonCopy,
  pauseReasonText,
  recorderStatusLabels,
  reportAgeLabel,
  attendanceText,
  liveRowTone,
  pausedReasonsText,
  waitingUploadsNote,
} from '../src/renderer/meetings/live-status-labels';
import { participant } from './fakes/api';

const heartbeat = '2026-12-11T10:00:00.000Z';
const presence = (over: Partial<RecorderPresence> = {}): RecorderPresence =>
  ({
    status: 'recording',
    pauseReason: null,
    muteMode: 'default',
    chunksSaved: 9,
    chunksUploaded: 7,
    chunksWaiting: 2,
    lastHeartbeatAt: heartbeat,
    ...over,
  }) as RecorderPresence;

const pauseReasons: PauseReason[] = [
  'mute_detected',
  'mute_unavailable',
  'manual',
  'device_interrupted',
  'permission_lost',
];

describe('live status row mapping', () => {
  it.each([
    ['recording', presence(), 'recording', false],
    ['idle', presence({ status: 'idle' }), 'idle', false],
    [
      'no signal (stale counts)',
      presence({ status: 'no_signal', muteMode: 'strict' }),
      'no_signal',
      true,
    ],
  ] as const)('maps %s', (_name, value, recorder, countsStale) => {
    const row = toLiveStatusRow(participant({ recorderPresence: value }));
    expect(row).toMatchObject({
      displayName: 'Mona Adel',
      recorder,
      pauseReason: null,
      muteMode: value.muteMode,
      counts: { saved: 9, uploaded: 7, waiting: 2 },
      countsStale,
      lastHeartbeatAt: heartbeat,
    });
  });

  it.each(pauseReasons)(
    'keeps the pause reason %s in the row model',
    (reason) => {
      const row = toLiveStatusRow(
        participant({
          recorderPresence: presence({ status: 'paused', pauseReason: reason }),
        }),
      );
      expect(row.recorder).toBe('paused');
      expect(row.pauseReason).toBe(reason);
    },
  );

  it.each(['recording', 'idle', 'no_signal'] as const)(
    'drops a stale pause reason from a %s row (Task 3.9)',
    (status) => {
      const row = toLiveStatusRow(
        participant({
          recorderPresence: presence({ status, pauseReason: 'manual' }),
        }),
      );
      expect(row.pauseReason).toBeNull();
    },
  );

  it('turns a reason this version does not know into "other", never the code (Task 3.9)', () => {
    const row = toLiveStatusRow(
      participant({
        recorderPresence: presence({
          status: 'paused',
          pauseReason: 'coffee_break' as PauseReason,
        }),
      }),
    );
    expect(row.pauseReason).toBe('other');
  });

  it('maps a participant who never reported to Not reported yet, not No signal', () => {
    expect(toLiveStatusRow(participant({ recorderPresence: null }))).toEqual({
      participantId: participant().id,
      displayName: 'Mona Adel',
      consentState: 'pending',
      conferenceApp: 'zoom',
      recorder: 'not_reported',
      pauseReason: null,
      muteMode: null,
      counts: null,
      countsStale: false,
      lastHeartbeatAt: null,
    });
  });

  it.each(['pending', 'granted', 'declined', 'withdrawn'] as const)(
    'carries the consent state %s',
    (consentState) => {
      const row = toLiveStatusRow(participant({ consentState }));
      expect(row.consentState).toBe(consentState);
      expect(consentLabels[consentState]).toMatch(/^[A-Z]/u);
    },
  );

  it('carries no user ID or raw presence to the renderer', () => {
    const row = toLiveStatusRow(participant({ recorderPresence: presence() }));
    expect(Object.keys(row)).not.toContain('userId');
    expect(Object.keys(row)).not.toContain('recorderPresence');
  });

  it('sorts by name and keeps equal names in a stable order', () => {
    const rows = [
      toLiveStatusRow(
        participant({ id: 'b', displayName: 'Same', userId: 'x' }),
      ),
      toLiveStatusRow(participant({ id: 'c', displayName: 'Ahmed' })),
      toLiveStatusRow(participant({ id: 'a', displayName: 'Same' })),
    ];
    expect(sortLiveStatusRows(rows).map((row) => row.participantId)).toEqual([
      'c',
      'a',
      'b',
    ]);
  });
});

describe('live status summary', () => {
  const rows = [
    presence(),
    presence({ chunksWaiting: 3 }),
    presence({ status: 'paused', pauseReason: 'manual', chunksWaiting: 0 }),
    presence({ status: 'idle', chunksWaiting: 1 }),
    presence({ status: 'no_signal', chunksWaiting: 4 }),
    null,
    null,
  ].map((value) => toLiveStatusRow(participant({ recorderPresence: value })));

  it('counts each state and sums waiting uploads across reporting laptops', () => {
    expect(summarizeLiveStatus(rows)).toEqual({
      recording: 2,
      paused: 1,
      idle: 1,
      noSignal: 1,
      notReported: 2,
      pausedByReason: [{ reason: 'manual', count: 1 }],
      reportingLaptops: 5,
      waitingUploads: 2 + 3 + 0 + 1 + 4,
    });
    // FE-07 shows the counts as a strip and names the paused reasons on
    // their own line, so the one summary sentence is gone.
    expect(pausedReasonsText(summarizeLiveStatus(rows))).toBe(
      '1 by participant',
    );
  });

  it('orders the paused breakdown and leaves out empty reasons (Task 3.9)', () => {
    const paused = (pauseReason: string) =>
      toLiveStatusRow(
        participant({
          recorderPresence: presence({
            status: 'paused',
            pauseReason: pauseReason as PauseReason,
          }),
        }),
      );
    const summary = summarizeLiveStatus([
      paused('manual'),
      paused('mute_detected'),
      paused('permission_lost'),
      paused('mute_detected'),
      paused('later_code'),
    ]);
    expect(summary.pausedByReason).toEqual([
      { reason: 'mute_detected', count: 2 },
      { reason: 'manual', count: 1 },
      { reason: 'permission_lost', count: 1 },
      { reason: 'other', count: 1 },
    ]);
    expect(pausedReasonsText(summary)).toBe(
      '2 muted, 1 by participant, 1 permission lost or unverified, 1 other reason',
    );
  });

  it('has no paused line when nobody is paused (FE-07)', () => {
    expect(
      pausedReasonsText(
        summarizeLiveStatus([
          toLiveStatusRow(participant({ recorderPresence: presence() })),
        ]),
      ),
    ).toBeNull();
  });

  it('marks each row by consent first, then by the server status (FE-07)', () => {
    const row = (
      consentState: 'pending' | 'granted' | 'declined' | 'withdrawn',
      value: RecorderPresence | null,
    ) =>
      liveRowTone(
        toLiveStatusRow(participant({ consentState, recorderPresence: value })),
      );
    expect(row('granted', presence())).toBe('recording');
    expect(
      row('granted', presence({ status: 'paused', pauseReason: 'manual' })),
    ).toBe('paused');
    expect(row('granted', presence({ status: 'idle' }))).toBe('connected');
    expect(row('granted', presence({ status: 'no_signal' }))).toBe('stale');
    expect(row('granted', null)).toBe('waiting');
    // Joining copies the account's consent (ADR 037): a pending row is an
    // account that does not agree, so it is never recorded.
    expect(row('pending', null)).toBe('unavailable');
    // A laptop that last reported Recording before its participant withdrew
    // is still not someone TraceMate may record.
    expect(row('withdrawn', presence())).toBe('unavailable');
    expect(row('declined', null)).toBe('unavailable');
  });

  it('states attendance and consent, naming only states that occur (FE-07)', () => {
    const rows = (
      ['granted', 'granted', 'pending', 'declined', 'withdrawn'] as const
    ).map((consentState) =>
      toLiveStatusRow(participant({ consentState, recorderPresence: null })),
    );
    // Pending and declined share their words, and are counted together.
    expect(attendanceText(rows)).toBe(
      '5 joined. Recording consent: 2 consented, 2 no consent, 1 withdrawn.',
    );
    expect(attendanceText([])).toBe(
      '0 joined. Recording consent: 0 consented.',
    );
  });

  it('labels the upload total as heartbeat based and not final', () => {
    expect(waitingUploadsNote).toMatch(/heartbeats/u);
    expect(waitingUploadsNote).toMatch(/not a final count/u);
  });

  it('is all zeros for an empty meeting', () => {
    expect(summarizeLiveStatus([])).toEqual({
      recording: 0,
      paused: 0,
      idle: 0,
      noSignal: 0,
      notReported: 0,
      pausedByReason: [],
      reportingLaptops: 0,
      waitingUploads: 0,
    });
  });
});

describe('live status labels', () => {
  it('uses the product words for each state', () => {
    expect(recorderStatusLabels).toEqual({
      recording: 'Recording',
      paused: 'Paused',
      idle: 'Idle',
      no_signal: 'No signal',
      not_reported: 'Not reported yet',
    });
  });

  it.each<[PauseReason, string, string]>([
    ['mute_detected', 'Muted', 'muted'],
    ['mute_unavailable', 'Mute status unknown', 'mute status unknown'],
    ['manual', 'By participant', 'by participant'],
    [
      'device_interrupted',
      'Microphone disconnected',
      'microphone disconnected',
    ],
    [
      'permission_lost',
      'Recording permission lost or can’t be verified',
      'permission lost or unverified',
    ],
  ])(
    'words the pause reason %s for the leader (Task 3.9)',
    (reason, label, summary) => {
      const copy = pauseReasonText(reason);
      expect(copy.label).toBe(label);
      expect(copy.summary).toBe(summary);
      expect(copy.hint).toMatch(/Ask /u);
      expect(`${copy.label} ${copy.hint}`).not.toContain(reason);
    },
  );

  it('has words for exactly the contract pause reasons', () => {
    expect(Object.keys(pauseReasonCopy).sort()).toEqual(
      [...pauseReasons].sort(),
    );
  });

  it('does not claim which mute check fired', () => {
    expect(pauseReasonCopy.mute_detected.label).toBe('Muted');
    expect(pauseReasonCopy.mute_detected.label).not.toMatch(
      /Zoom|Teams|Meet|app|microphone/iu,
    );
  });

  // ADR 028 proposal 1: the desktop sends permission_lost both when microphone
  // or consent permission is really lost and for its authorization_unavailable
  // (the consent check could not be confirmed). The words must hold for both.
  it('words permission_lost so it also covers an unverifiable authorization', () => {
    const copy = pauseReasonCopy.permission_lost;
    expect(copy.label).toMatch(/lost or can’t be verified/u);
    expect(copy.hint).toMatch(/lost, or could not confirm/u);
    expect(copy.hint).toMatch(/connection/u);
  });

  it('has a neutral fallback for a reason it does not know', () => {
    expect(pauseReasonText('other')).toMatchObject({
      label: 'Other reason',
      summary: 'other reason',
    });
  });

  it.each([
    ['owner', true],
    ['leader', true],
    ['member', false],
    ['reviewer', false],
    [null, false],
  ] as const)('role %s may see live status: %s', (role, allowed) => {
    expect(canSeeLiveStatus(role)).toBe(allowed);
  });

  it('names conference apps and a missing one', () => {
    expect(conferenceAppLabel('google_meet')).toBe('Google Meet');
    expect(conferenceAppLabel(null)).toBe('Not given');
  });

  it('shows report age as display text that never contradicts the server', () => {
    const at = Date.parse(heartbeat);
    expect(reportAgeLabel('recording', heartbeat, at + 300)).toBe('Just now');
    expect(reportAgeLabel('recording', heartbeat, at + 4_200)).toBe('4 s ago');
    // A skewed laptop clock cannot make a live row look older than 20 s.
    expect(reportAgeLabel('paused', heartbeat, at + 600_000)).toBe('20 s ago');
    // Or newer than the clock, if this laptop runs behind.
    expect(reportAgeLabel('idle', heartbeat, at - 9_000)).toBe('Just now');
    // And a No signal row never reads as fresh.
    expect(reportAgeLabel('no_signal', heartbeat, at + 2_000)).toBe(
      'Over 20 s ago',
    );
    expect(reportAgeLabel('no_signal', heartbeat, at + 45_000)).toBe(
      '45 s ago',
    );
    expect(reportAgeLabel('no_signal', heartbeat, at + 600_000)).toBe(
      '10 min ago',
    );
    expect(reportAgeLabel('not_reported', null, at)).toBe('Never');
  });
});

describe('participant list validation for the panel', () => {
  const valid = participant({ recorderPresence: presence() });

  it('accepts a named participant with a full presence or none', () => {
    expect(isListedParticipant(valid)).toBe(true);
    expect(isListedParticipant(participant())).toBe(true);
    expect(isListedParticipantPage({ items: [valid], nextCursor: null })).toBe(
      true,
    );
  });

  it.each([
    ['no display name', { displayName: undefined }],
    ['an empty display name', { displayName: '' }],
    [
      'paused without a reason',
      {
        recorderPresence: presence({
          status: 'paused',
          pauseReason: null as never,
        }),
      },
    ],
    [
      'an unknown status',
      { recorderPresence: presence({ status: 'gone' as never }) },
    ],
    [
      'a malformed pause reason',
      {
        recorderPresence: presence({
          status: 'paused',
          pauseReason: 'Not a code!' as never,
        }),
      },
    ],
    ['a negative count', { recorderPresence: presence({ chunksWaiting: -1 }) }],
    [
      'a fractional count',
      { recorderPresence: presence({ chunksSaved: 1.5 }) },
    ],
    [
      'an unknown mute mode',
      { recorderPresence: presence({ muteMode: 'loud' as never }) },
    ],
    ['a bad time', { recorderPresence: presence({ lastHeartbeatAt: 'soon' }) }],
  ] as const)('rejects %s', (_name, over) => {
    expect(
      isListedParticipant({ ...valid, ...over } as MeetingParticipant),
    ).toBe(false);
  });

  // Task 3.9: a well-formed code from a newer API is accepted (and shown as
  // "Other reason") instead of failing the whole page and stopping the panel.
  it('accepts a pause reason from a newer API', () => {
    expect(
      isListedParticipant({
        ...valid,
        recorderPresence: presence({
          status: 'paused',
          pauseReason: 'nap' as never,
        }),
      }),
    ).toBe(true);
  });

  it('still lets the join flow read a participant from an older API without a name', () => {
    const older: Partial<MeetingParticipant> = { ...valid };
    delete older.displayName;
    expect(isMeetingParticipant(older)).toBe(true);
    expect(isListedParticipant(older)).toBe(false);
    expect(isRecorderPresence(presence({ status: 'no_signal' }))).toBe(true);
  });
});
