/**
 * The realtime hub (ADR 038). It keeps the open event streams of this process
 * and fans a signal out to the users that should hear it.
 *
 * A signal says that something changed. It carries no data: the client reads
 * the new state from the normal, authorized routes. That keeps this channel
 * free of any privacy decision, and a missed signal costs nothing because the
 * client reads everything again whenever its stream (re)connects.
 */

export const eventTopics = [
  'projects',
  'members',
  'meetings',
  'attendance',
  'meeting-consent',
  'processing',
  // The account's own recording consent changed (ADR 037). Sent only to that
  // account's devices, with no project or meeting.
  'consent',
] as const;

export type EventTopic = (typeof eventTopics)[number];

export interface EventSignal {
  topic: EventTopic;
  projectId?: string;
  meetingId?: string;
}

/** The part of a response the hub writes to. Tests replace it. */
export interface StreamSink {
  write(chunk: string): boolean;
  end(): void;
  /** Bytes accepted by `write` that the socket has not taken yet. */
  readonly bufferedBytes: number;
}

export interface HubOptions {
  /** Open streams one account may hold. The oldest is closed past it. */
  maxStreamsPerUser: number;
  /**
   * The quiet period that merges a burst of the same signal into one delivery
   * after the first. The first delivery is immediate.
   */
  coalesceMs: number;
  /** A stream that falls this far behind is closed and reconnects. */
  maxBufferedBytes: number;
}

export const hubDefaults: HubOptions = {
  maxStreamsPerUser: 8,
  coalesceMs: 250,
  maxBufferedBytes: 65_536,
};

export type CloseReason =
  'client' | 'evicted' | 'slow' | 'revoked' | 'shutdown' | 'error';

export interface EventConnection {
  readonly userId: string;
  /** Writes a comment line that keeps the connection alive. */
  heartbeat(): void;
  close(reason: CloseReason): void;
}

export interface EventHub {
  /** Opens a stream. The caller sends the response headers first. */
  connect(
    userId: string,
    sink: StreamSink,
    onClose?: (reason: CloseReason) => void,
  ): EventConnection;
  publish(userIds: Iterable<string>, signal: EventSignal): void;
  connectedUserIds(): ReadonlySet<string>;
  /** The number of open streams. */
  readonly size: number;
  closeAll(reason?: CloseReason): void;
}

function keyOf(signal: EventSignal): string {
  return `${signal.topic}|${signal.projectId ?? ''}|${signal.meetingId ?? ''}`;
}

function frame(id: number, signal: EventSignal): string {
  return `id: ${id}\nevent: signal\ndata: ${JSON.stringify(signal)}\n\n`;
}

interface Pending {
  timer: NodeJS.Timeout;
  waiting: EventSignal | undefined;
}

export function createEventHub(overrides: Partial<HubOptions> = {}): EventHub {
  const options = { ...hubDefaults, ...overrides };
  const byUser = new Map<string, Set<Connection>>();
  let count = 0;

  class Connection implements EventConnection {
    private readonly pending = new Map<string, Pending>();
    private nextId = 1;
    private closed = false;

    constructor(
      readonly userId: string,
      private readonly sink: StreamSink,
      private readonly onClose: ((reason: CloseReason) => void) | undefined,
    ) {}

    heartbeat(): void {
      this.write(': keepalive\n\n');
    }

    /** First signal of its kind goes at once. Repeats inside the window merge into one more. */
    deliver(signal: EventSignal): void {
      if (this.closed) return;
      // Meeting-sensitive signals have an audience checked at publication.
      // Send immediately so a queued copy cannot outlive that Host assignment.
      if (signal.topic === 'attendance' || signal.topic === 'meeting-consent') {
        this.write(frame(this.nextId++, signal));
        return;
      }
      const key = keyOf(signal);
      const entry = this.pending.get(key);
      if (entry) {
        entry.waiting = signal;
        return;
      }
      if (!this.write(frame(this.nextId++, signal))) return;
      this.arm(key);
    }

    private arm(key: string): void {
      const timer = setTimeout(() => {
        const entry = this.pending.get(key);
        if (!entry || this.closed) return;
        const waiting = entry.waiting;
        if (!waiting) {
          this.pending.delete(key);
          return;
        }
        entry.waiting = undefined;
        if (!this.write(frame(this.nextId++, waiting))) return;
        this.arm(key);
      }, options.coalesceMs);
      timer.unref();
      const previous = this.pending.get(key);
      this.pending.set(key, { timer, waiting: previous?.waiting });
    }

    private write(chunk: string): boolean {
      if (this.closed) return false;
      try {
        this.sink.write(chunk);
      } catch {
        this.close('error');
        return false;
      }
      if (this.sink.bufferedBytes > options.maxBufferedBytes) {
        this.close('slow');
        return false;
      }
      return true;
    }

    close(reason: CloseReason): void {
      if (this.closed) return;
      this.closed = true;
      for (const entry of this.pending.values()) clearTimeout(entry.timer);
      this.pending.clear();
      const own = byUser.get(this.userId);
      if (own?.delete(this)) {
        count -= 1;
        if (own.size === 0) byUser.delete(this.userId);
      }
      try {
        this.sink.end();
      } catch {
        // The socket is already gone.
      }
      this.onClose?.(reason);
    }
  }

  return {
    connect(userId, sink, onClose) {
      const own = byUser.get(userId) ?? new Set<Connection>();
      byUser.set(userId, own);
      // Sets keep insertion order, so the first entry is the oldest stream.
      while (own.size >= options.maxStreamsPerUser) {
        const oldest = own.values().next().value;
        if (!oldest) break;
        oldest.close('evicted');
      }
      const connection = new Connection(userId, sink, onClose);
      const current = byUser.get(userId) ?? own;
      current.add(connection);
      byUser.set(userId, current);
      count += 1;
      return connection;
    },
    publish(userIds, signal) {
      for (const userId of userIds) {
        const own = byUser.get(userId);
        if (!own) continue;
        for (const connection of [...own]) connection.deliver(signal);
      }
    },
    connectedUserIds() {
      return new Set(byUser.keys());
    },
    get size() {
      return count;
    },
    closeAll(reason = 'shutdown') {
      for (const own of [...byUser.values()]) {
        for (const connection of [...own]) connection.close(reason);
      }
    },
  };
}
