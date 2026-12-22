import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEventHub,
  type CloseReason,
  type StreamSink,
} from '../src/modules/events/hub.js';

const alice = '11111111-1111-4111-8111-111111111111';
const bob = '22222222-2222-4222-8222-222222222222';
const project = '33333333-3333-4333-8333-333333333333';
const otherProject = '44444444-4444-4444-8444-444444444444';

function fakeSink() {
  const writes: string[] = [];
  const sink = {
    ended: false,
    buffered: 0,
    fail: false,
    write(chunk: string) {
      if (sink.fail) throw new Error('socket closed');
      writes.push(chunk);
      return true;
    },
    end() {
      sink.ended = true;
    },
    get bufferedBytes() {
      return sink.buffered;
    },
  };
  return { sink: sink satisfies StreamSink, writes, state: sink };
}

/** The signals a sink received, in order. Comments are left out. */
function signalsOf(writes: string[]) {
  return writes
    .filter((chunk) => chunk.includes('event: signal'))
    .map(
      (chunk) =>
        JSON.parse(/data: (.*)\n/u.exec(chunk)?.[1] ?? 'null') as unknown,
    );
}

describe('realtime hub (ADR 038)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('delivers a signal to the stream of a named user at once', () => {
    const hub = createEventHub();
    const first = fakeSink();
    hub.connect(alice, first.sink);
    hub.publish([alice], { topic: 'meetings', projectId: project });
    expect(signalsOf(first.writes)).toEqual([
      { topic: 'meetings', projectId: project },
    ]);
    expect(first.writes[0]).toMatch(/^id: 1\nevent: signal\ndata: /u);
  });

  it('reaches only the users it is addressed to', () => {
    const hub = createEventHub();
    const a = fakeSink();
    const b = fakeSink();
    hub.connect(alice, a.sink);
    hub.connect(bob, b.sink);
    hub.publish([alice], { topic: 'members', projectId: project });
    expect(signalsOf(a.writes)).toHaveLength(1);
    expect(b.writes).toEqual([]);
  });

  it('reaches every stream of the same user, for example two devices', () => {
    const hub = createEventHub();
    const laptop = fakeSink();
    const desktop = fakeSink();
    hub.connect(alice, laptop.sink);
    hub.connect(alice, desktop.sink);
    hub.publish([alice], { topic: 'projects' });
    expect(signalsOf(laptop.writes)).toHaveLength(1);
    expect(signalsOf(desktop.writes)).toHaveLength(1);
  });

  it('sends the first signal at once, merges a burst, then sends one more', () => {
    const hub = createEventHub({ coalesceMs: 250 });
    const a = fakeSink();
    hub.connect(alice, a.sink);
    const signal = { topic: 'attendance', projectId: project } as const;
    for (let beat = 0; beat < 20; beat++) hub.publish([alice], signal);
    expect(signalsOf(a.writes)).toHaveLength(1);
    vi.advanceTimersByTime(250);
    expect(signalsOf(a.writes)).toHaveLength(2);
    vi.advanceTimersByTime(5_000);
    expect(signalsOf(a.writes)).toHaveLength(2);
  });

  it('drops a waiting Host-only copy for a former Host but keeps the new Host’s (ADR 040)', () => {
    const hub = createEventHub({ coalesceMs: 250 });
    const meetingId = '55555555-5555-4555-8555-555555555555';
    const formerHost = fakeSink();
    const newHost = fakeSink();
    hub.connect(alice, formerHost.sink);
    hub.connect(bob, newHost.sink);
    const attendance = {
      topic: 'attendance',
      projectId: project,
      meetingId,
    } as const;
    const unrelated = {
      topic: 'meetings',
      projectId: project,
      meetingId,
    } as const;
    for (let beat = 0; beat < 3; beat++) {
      hub.publish([alice, bob], attendance);
      hub.publish([alice], unrelated);
    }
    expect(signalsOf(formerHost.writes)).toHaveLength(2);
    expect(signalsOf(newHost.writes)).toHaveLength(1);

    hub.discard(attendance, new Set([bob]));
    vi.advanceTimersByTime(250);

    // The former Host hears no queued attendance copy; other topics still merge.
    expect(signalsOf(formerHost.writes)).toEqual([
      attendance,
      unrelated,
      unrelated,
    ]);
    expect(signalsOf(newHost.writes)).toEqual([attendance, attendance]);
    // Discarding does not block the stream: once the window passes, a newly
    // published signal (with a fresh audience check) goes at once.
    hub.publish([alice], attendance);
    expect(signalsOf(formerHost.writes)).toHaveLength(4);
  });

  it('does not delay a signal that follows a quiet period', () => {
    const hub = createEventHub({ coalesceMs: 250 });
    const a = fakeSink();
    hub.connect(alice, a.sink);
    hub.publish([alice], { topic: 'meetings', projectId: project });
    vi.advanceTimersByTime(1_000);
    hub.publish([alice], { topic: 'meetings', projectId: project });
    expect(signalsOf(a.writes)).toHaveLength(2);
  });

  it('keeps different projects and topics apart when merging', () => {
    const hub = createEventHub({ coalesceMs: 250 });
    const a = fakeSink();
    hub.connect(alice, a.sink);
    hub.publish([alice], { topic: 'meetings', projectId: project });
    hub.publish([alice], { topic: 'meetings', projectId: otherProject });
    hub.publish([alice], { topic: 'members', projectId: project });
    expect(signalsOf(a.writes)).toHaveLength(3);
  });

  it('closes the oldest stream, not the new one, past the per-user cap', () => {
    const hub = createEventHub({ maxStreamsPerUser: 2 });
    const closed: CloseReason[] = [];
    const first = fakeSink();
    const second = fakeSink();
    const third = fakeSink();
    hub.connect(alice, first.sink, (reason) => closed.push(reason));
    hub.connect(alice, second.sink);
    hub.connect(alice, third.sink);
    expect(first.state.ended).toBe(true);
    expect(closed).toEqual(['evicted']);
    expect(second.state.ended).toBe(false);
    expect(third.state.ended).toBe(false);
    expect(hub.size).toBe(2);
  });

  it('closes a stream that falls too far behind', () => {
    const hub = createEventHub({ maxBufferedBytes: 100 });
    const slow = fakeSink();
    const reasons: CloseReason[] = [];
    hub.connect(alice, slow.sink, (reason) => reasons.push(reason));
    slow.state.buffered = 101;
    hub.publish([alice], { topic: 'projects' });
    expect(slow.state.ended).toBe(true);
    expect(reasons).toEqual(['slow']);
    expect(hub.size).toBe(0);
  });

  it('forgets a stream whose socket throws', () => {
    const hub = createEventHub();
    const broken = fakeSink();
    hub.connect(alice, broken.sink);
    broken.state.fail = true;
    hub.publish([alice], { topic: 'projects' });
    expect(hub.size).toBe(0);
    expect(hub.connectedUserIds().size).toBe(0);
  });

  it('stops delivering after close and clears its timers', () => {
    const hub = createEventHub({ coalesceMs: 250 });
    const a = fakeSink();
    const connection = hub.connect(alice, a.sink);
    hub.publish([alice], { topic: 'meetings' });
    hub.publish([alice], { topic: 'meetings' });
    connection.close('client');
    vi.advanceTimersByTime(1_000);
    hub.publish([alice], { topic: 'meetings' });
    expect(signalsOf(a.writes)).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lists who is connected and closes everyone on shutdown', () => {
    const hub = createEventHub();
    const a = fakeSink();
    const b = fakeSink();
    hub.connect(alice, a.sink);
    hub.connect(bob, b.sink);
    expect([...hub.connectedUserIds()].sort()).toEqual([alice, bob].sort());
    hub.closeAll();
    expect(a.state.ended && b.state.ended).toBe(true);
    expect(hub.size).toBe(0);
  });

  it('writes a comment as a heartbeat', () => {
    const hub = createEventHub();
    const a = fakeSink();
    hub.connect(alice, a.sink).heartbeat();
    expect(a.writes).toEqual([': keepalive\n\n']);
  });
});
