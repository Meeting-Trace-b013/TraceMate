import { describe, expect, it } from 'vitest';
import {
  concerns,
  parseRealtimeSignal,
  type RealtimeSignal,
} from '../src/realtime';
import {
  createSseParser,
  maxSseLineLength,
  type SseFrame,
} from '../src/main/realtime/sse-parser';

const project = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const meeting = '55555555-5555-4555-8555-555555555555';

function parse(...chunks: string[]) {
  const frames: SseFrame[] = [];
  const parser = createSseParser((frame) => frames.push(frame));
  for (const chunk of chunks) expect(parser.push(chunk)).toBe(true);
  return frames;
}

describe('server-sent events parser', () => {
  it('reads an event with its data', () => {
    expect(parse('event: signal\ndata: {"a":1}\n\n')).toEqual([
      { event: 'signal', data: '{"a":1}' },
    ]);
  });

  it('reads frames that arrive in pieces of any size', () => {
    const text = 'id: 1\nevent: signal\ndata: {"topic":"meetings"}\n\n';
    for (let size = 1; size <= text.length; size += 1) {
      const pieces = text.match(new RegExp(`.{1,${size}}`, 'gsu')) ?? [];
      expect(parse(...pieces)).toEqual([
        { event: 'signal', data: '{"topic":"meetings"}' },
      ]);
    }
  });

  it('accepts CRLF and lone CR line ends, also split across chunks', () => {
    expect(parse('event: ready\r\ndata: {}\r\n\r\n')).toEqual([
      { event: 'ready', data: '{}' },
    ]);
    expect(parse('event: ready\rdata: {}\r\r')).toEqual([
      { event: 'ready', data: '{}' },
    ]);
    expect(parse('event: ready\r', '\ndata: {}\r', '\n\r', '\n')).toEqual([
      { event: 'ready', data: '{}' },
    ]);
  });

  it('ignores comments, which are the heartbeat', () => {
    expect(parse(': keepalive\n\n: keepalive\n\n')).toEqual([]);
    expect(parse(': hi\nevent: signal\ndata: 1\n\n')).toEqual([
      { event: 'signal', data: '1' },
    ]);
  });

  it('joins several data lines and defaults the event name', () => {
    expect(parse('data: a\ndata: b\n\n')).toEqual([
      { event: 'message', data: 'a\nb' },
    ]);
  });

  it('drops a frame with no data and keeps the next one clean', () => {
    expect(parse('event: lonely\n\nevent: signal\ndata: 2\n\n')).toEqual([
      { event: 'signal', data: '2' },
    ]);
  });

  it('keeps a field value that has a colon and no leading space', () => {
    expect(parse('data:{"a":"b:c"}\n\n')).toEqual([
      { event: 'message', data: '{"a":"b:c"}' },
    ]);
  });

  it('refuses a line that never ends', () => {
    const parser = createSseParser(() => undefined);
    expect(parser.push('data: ' + 'x'.repeat(maxSseLineLength + 1))).toBe(
      false,
    );
  });
});

describe('realtime signal validation', () => {
  it('accepts every topic with optional ids and lowercases the ids', () => {
    expect(
      parseRealtimeSignal({
        topic: 'meetings',
        projectId: project.toUpperCase(),
        meetingId: meeting,
      }),
    ).toEqual({
      kind: 'signal',
      topic: 'meetings',
      projectId: project,
      meetingId: meeting,
    });
    expect(parseRealtimeSignal({ topic: 'projects' })).toEqual({
      kind: 'signal',
      topic: 'projects',
      projectId: null,
      meetingId: null,
    });
  });

  it('drops anything unexpected', () => {
    for (const value of [
      null,
      undefined,
      'meetings',
      7,
      [],
      {},
      { topic: 'secrets' },
      { topic: 'meetings', projectId: 'not-a-uuid' },
      { topic: 'meetings', projectId: 5 },
      { topic: 'meetings', meetingId: '../etc' },
    ]) {
      expect(parseRealtimeSignal(value)).toBeNull();
    }
  });

  it('does not copy extra fields from the server', () => {
    const signal = parseRealtimeSignal({
      topic: 'members',
      projectId: project,
      token: 'x',
      role: 'leader',
    });
    expect(signal).toEqual({
      kind: 'signal',
      topic: 'members',
      projectId: project,
      meetingId: null,
    });
  });
});

describe('which signals concern a view', () => {
  const members = (projectId: string | null): RealtimeSignal => ({
    kind: 'signal',
    topic: 'members',
    projectId,
    meetingId: null,
  });

  it('always concerns a resync', () => {
    expect(
      concerns({ kind: 'resync' }, ['members'], { projectId: project }),
    ).toBe(true);
  });

  it('needs a topic the view shows', () => {
    expect(concerns(members(project), ['meetings'])).toBe(false);
    expect(concerns(members(project), ['meetings', 'members'])).toBe(true);
  });

  it('skips a signal about another project or meeting', () => {
    expect(concerns(members(other), ['members'], { projectId: project })).toBe(
      false,
    );
    expect(
      concerns(members(project), ['members'], { projectId: project }),
    ).toBe(true);
    const attendance: RealtimeSignal = {
      kind: 'signal',
      topic: 'attendance',
      projectId: project,
      meetingId: meeting,
    };
    expect(concerns(attendance, ['attendance'], { meetingId: other })).toBe(
      false,
    );
    expect(concerns(attendance, ['attendance'], { meetingId: meeting })).toBe(
      true,
    );
  });

  it('lets a signal without a project reach every view of its topic', () => {
    expect(concerns(members(null), ['members'], { projectId: project })).toBe(
      true,
    );
  });
});
