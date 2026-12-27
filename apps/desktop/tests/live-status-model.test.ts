import type {
  AttendanceInterval,
  MeetingParticipant,
  MeetingRosterEntry,
  PauseReason,
  RecorderPresence,
} from '@tracemate/contracts';
import { describe, expect, it } from 'vitest';
import { sortLiveStatusRows, toLiveStatusRow } from '../src/live-status';
import {
  isListedParticipant,
  isListedParticipantPage,
  isMeetingParticipant,
  isMeetingRosterEntry,
  isMeetingRosterPage,
  isRecorderPresence,
} from '../src/main/api-validation';
import {
  consentLabels,
  formatStayTime,
  stayTimelineText,
  pauseReasonCopy,
  pauseReasonText,
  liveRowTone,
  microphoneLabels,
  microphoneNotes,
} from '../src/renderer/meetings/live-status-labels';
import { participant, rosterEntry } from './fakes/api';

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

const joinedAt = '2026-12-06T11:05:00.000Z';
const leftAt = '2026-12-06T11:20:00.000Z';
const rejoinedAt = '2026-12-06T11:30:00.000Z';
const openStay: AttendanceInterval = {
  joinedAt,
  leftAt: null,
  leaveReason: null,
};
const leftStay: AttendanceInterval = {
  joinedAt,
  leftAt,
  leaveReason: 'left',
};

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
    const row = toLiveStatusRow(rosterEntry({ recorderPresence: value }));
    expect(row).toMatchObject({
      displayName: 'Mona Adel',
      joined: true,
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
        rosterEntry({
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
        rosterEntry({
          recorderPresence: presence({ status, pauseReason: 'manual' }),
        }),
      );
      expect(row.pauseReason).toBeNull();
    },
  );

  it('turns a reason this version does not know into "other", never the code (Task 3.9)', () => {
    const row = toLiveStatusRow(
      rosterEntry({
        recorderPresence: presence({
          status: 'paused',
          pauseReason: 'coffee_break' as PauseReason,
        }),
      }),
    );
    expect(row.pauseReason).toBe('other');
  });

  it('maps a joined member who never reported to Not reported yet, not No signal', () => {
    expect(toLiveStatusRow(rosterEntry({ isHost: true }))).toEqual({
      userId: rosterEntry().userId,
      participantId: rosterEntry().participantId,
      displayName: 'Mona Adel',
      projectRole: 'member',
      isHost: true,
      joined: true,
      // An older server sends no stays: a participant counts as present.
      present: true,
      intervals: [],
      consent: 'consented',
      microphone: 'ready',
      conferenceApp: 'zoom',
      online: true,
      connectionLost: false,
      recorder: 'not_reported',
      pauseReason: null,
      muteMode: null,
      counts: null,
      countsStale: false,
      lastHeartbeatAt: null,
    });
  });

  it('maps a member who has not joined (FR-039)', () => {
    const row = toLiveStatusRow(
      rosterEntry({ participantId: null, consent: 'withdrawn', online: false }),
    );
    expect(row).toMatchObject({
      participantId: null,
      joined: false,
      online: false,
      connectionLost: false,
      consent: 'withdrawn',
      microphone: 'unknown',
      conferenceApp: null,
      recorder: 'not_reported',
    });
    expect(liveRowTone(row)).toBe('absent');
  });

  it.each(['consented', 'no_consent', 'withdrawn'] as const)(
    'carries the account consent %s',
    (consent) => {
      const row = toLiveStatusRow(rosterEntry({ consent }));
      expect(row.consent).toBe(consent);
      expect(consentLabels[consent]).toMatch(/^[A-Z]/u);
    },
  );

  it('carries no raw presence to the renderer', () => {
    const row = toLiveStatusRow(rosterEntry({ recorderPresence: presence() }));
    expect(Object.keys(row)).not.toContain('recorderPresence');
    expect(Object.keys(row)).not.toContain('joinedAt');
  });

  it('lists joined members first, then by name, in a stable order', () => {
    const rows = [
      toLiveStatusRow(
        rosterEntry({ userId: 'b', displayName: 'Same', participantId: 'pb' }),
      ),
      toLiveStatusRow(
        rosterEntry({ userId: 'd', displayName: 'Aya', participantId: null }),
      ),
      toLiveStatusRow(
        rosterEntry({ userId: 'c', displayName: 'Ahmed', participantId: 'pc' }),
      ),
      toLiveStatusRow(
        rosterEntry({ userId: 'a', displayName: 'Same', participantId: 'pa' }),
      ),
    ];
    expect(sortLiveStatusRows(rows).map((row) => row.userId)).toEqual([
      'c',
      'a',
      'b',
      'd',
    ]);
  });
});

describe('live status row tone', () => {
  it('marks each row by attendance, then consent, then the server status (FR-039)', () => {
    const row = (
      consent: MeetingRosterEntry['consent'],
      value: RecorderPresence | null,
    ) =>
      liveRowTone(
        toLiveStatusRow(rosterEntry({ consent, recorderPresence: value })),
      );
    expect(row('consented', presence())).toBe('recording');
    expect(
      row('consented', presence({ status: 'paused', pauseReason: 'manual' })),
    ).toBe('paused');
    expect(row('consented', presence({ status: 'idle' }))).toBe('connected');
    expect(row('consented', presence({ status: 'no_signal' }))).toBe('stale');
    expect(row('consented', null)).toBe('waiting');
    expect(row('no_consent', null)).toBe('unavailable');
    // A laptop that last reported Recording before its member withdrew is
    // still not someone TraceMate may record.
    expect(row('withdrawn', presence())).toBe('unavailable');
    expect(
      liveRowTone(toLiveStatusRow(rosterEntry({ participantId: null }))),
    ).toBe('absent');
  });
});

describe('microphone readiness labels (FR-039)', () => {
  it('words each readiness and says what to do about it', () => {
    expect(microphoneLabels).toEqual({
      ready: 'Ready',
      no_permission: 'No permission',
      no_device: 'No microphone',
      unknown: 'Unknown',
    });
    for (const note of Object.values(microphoneNotes))
      expect(note.length).toBeGreaterThan(10);
    expect(microphoneNotes.unknown).toMatch(/45 s/u);
  });
});

describe('live status labels', () => {
  it.each<[PauseReason, string]>([
    ['mute_detected', 'Muted'],
    ['mute_unavailable', 'Mute status unknown'],
    ['manual', 'By participant'],
    ['device_interrupted', 'Microphone disconnected'],
    ['permission_lost', 'Recording permission lost or can’t be verified'],
  ])('words the pause reason %s for the leader (Task 3.9)', (reason, label) => {
    const copy = pauseReasonText(reason);
    expect(copy.label).toBe(label);
    expect(copy.hint).toMatch(/Ask /u);
    expect(`${copy.label} ${copy.hint}`).not.toContain(reason);
  });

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
    expect(pauseReasonText('other').label).toBe('Other reason');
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

describe('roster validation for the panel (FR-039)', () => {
  it('accepts a joined member and one who has not joined', () => {
    expect(isMeetingRosterEntry(rosterEntry())).toBe(true);
    expect(
      isMeetingRosterEntry(rosterEntry({ recorderPresence: presence() })),
    ).toBe(true);
    expect(isMeetingRosterEntry(rosterEntry({ participantId: null }))).toBe(
      true,
    );
    expect(
      isMeetingRosterPage({
        items: [rosterEntry(), rosterEntry({ participantId: null })],
        nextCursor: null,
      }),
    ).toBe(true);
  });

  it.each([
    ['an unknown consent', { consent: 'granted' }],
    ['an unknown microphone', { microphone: 'loud' }],
    ['an unknown role', { projectRole: 'owner' }],
    ['no Host flag', { isHost: undefined }],
    ['no online flag (FEAT-08)', { online: undefined }],
    ['an online flag that is not a boolean', { online: 'yes' }],
    ['a connection mark that is not a boolean', { connectionLost: 'yes' }],
    ['an empty name', { displayName: '' }],
    ['a joined member without a join time', { joinedAt: null }],
    [
      'a member who has not joined with a join time',
      { participantId: null, joinedAt: '2026-12-06T11:05:00.000Z' },
    ],
    [
      'a member who has not joined with a recorder',
      { participantId: null, recorderPresence: presence() },
    ],
    [
      'a malformed recorder',
      { recorderPresence: presence({ chunksSaved: -1 }) },
    ],
  ] as const)('rejects %s', (_name, over) => {
    expect(
      isMeetingRosterEntry({
        ...rosterEntry(over as Partial<MeetingRosterEntry>),
        ...over,
      }),
    ).toBe(false);
  });
});

describe('leaving and joining again (FEAT-09)', () => {
  it('maps presence and stays, and greys out only a member who chose Leave', () => {
    const left = toLiveStatusRow(
      rosterEntry({
        present: false,
        intervals: [leftStay],
        recorderPresence: presence({ status: 'idle' }),
      }),
    );
    expect(left).toMatchObject({
      joined: true,
      present: false,
      intervals: [leftStay],
    });
    expect(liveRowTone(left)).toBe('absent');
    // A disconnected desktop may still be recording on its own.
    const disconnected = toLiveStatusRow(
      rosterEntry({
        present: false,
        intervals: [{ ...leftStay, leaveReason: 'disconnected' }],
        recorderPresence: presence(),
      }),
    );
    expect(liveRowTone(disconnected)).toBe('recording');
    const back = toLiveStatusRow(
      rosterEntry({
        present: true,
        intervals: [leftStay, { ...openStay, joinedAt: rejoinedAt }],
      }),
    );
    expect(back.present).toBe(true);
  });

  it('says every join and leave in order', () => {
    expect(
      stayTimelineText([
        leftStay,
        {
          joinedAt: rejoinedAt,
          leftAt: '2026-12-06T12:00:00.000Z',
          leaveReason: 'meeting_ended',
        },
      ]),
    ).toBe(
      `Joined ${formatStayTime(joinedAt)} · left ${formatStayTime(leftAt)} · rejoined ${formatStayTime(rejoinedAt)}`,
    );
    expect(
      stayTimelineText([{ ...leftStay, leaveReason: 'disconnected' }]),
    ).toBe(
      `Joined ${formatStayTime(joinedAt)} · disconnected ${formatStayTime(leftAt)}`,
    );
  });

  it('accepts stays from a current server and still reads an older one', () => {
    expect(
      isMeetingRosterEntry(
        rosterEntry({ present: true, intervals: [openStay] }),
      ),
    ).toBe(true);
    expect(
      isMeetingRosterEntry(
        rosterEntry({ participantId: null, present: false, intervals: [] }),
      ),
    ).toBe(true);
    expect(
      isMeetingParticipant(
        participant({
          present: false,
          intervals: [leftStay, openStay].slice(0, 1),
        }),
      ),
    ).toBe(true);
    expect(isMeetingParticipant(participant())).toBe(true);
  });

  it.each([
    [
      'present with a closed latest stay',
      { present: true, intervals: [leftStay] },
    ],
    [
      'away with an open latest stay',
      { present: false, intervals: [openStay] },
    ],
    ['presence without stays', { present: true }],
    ['stays without presence', { intervals: [openStay] }],
    [
      'an unknown reason',
      { present: false, intervals: [{ ...leftStay, leaveReason: 'kicked' }] },
    ],
    [
      'a closed stay without a reason',
      { present: false, intervals: [{ ...leftStay, leaveReason: null }] },
    ],
    [
      'an open stay with a reason',
      { present: true, intervals: [{ ...openStay, leaveReason: 'left' }] },
    ],
    [
      'too many stays',
      { present: false, intervals: Array.from({ length: 51 }, () => leftStay) },
    ],
  ] as const)('rejects %s', (_name, over) => {
    expect(isMeetingRosterEntry({ ...rosterEntry(), ...over })).toBe(false);
    expect(isMeetingParticipant({ ...participant(), ...over })).toBe(false);
  });

  it('rejects stays or presence for a member who has not joined', () => {
    expect(
      isMeetingRosterEntry(
        rosterEntry({
          participantId: null,
          present: true,
          intervals: [openStay],
        }),
      ),
    ).toBe(false);
    expect(
      isMeetingRosterEntry(
        rosterEntry({
          participantId: null,
          present: false,
          intervals: [leftStay],
        }),
      ),
    ).toBe(false);
  });
});
