// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeetingReading } from '../src/protocol';
import { readMeetMicrophone } from '../src/meet/detect';
import {
  createMeetWatcher,
  debounceMs,
  heartbeatMs,
  pollMs,
} from '../src/meet/watcher';

// happy-dom replaces the global URL, so resolve paths with Node's helpers.
const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

const fixture = (name: string) =>
  readFileSync(join(fixtures, `${name}.html`), 'utf8');

function toggle(): HTMLButtonElement {
  return document.querySelector('[aria-label*="microphone (ctrl + d)"]')!;
}

function setMuted(muted: boolean): void {
  const button = toggle();
  button.setAttribute('data-is-muted', String(muted));
  button.setAttribute(
    'aria-label',
    muted ? 'Turn on microphone (ctrl + d)' : 'Turn off microphone (ctrl + d)',
  );
}

describe('Meet watcher', () => {
  let sent: MeetingReading[];
  let started: Array<{ stop(): void }>;

  beforeEach(() => {
    started = [];
    vi.useFakeTimers({ now: 1_000_000 });
    document.body.innerHTML = fixture('meet-call-en-unmuted');
    sent = [];
  });

  afterEach(() => {
    // A watcher left observing document.body would keep reporting into the
    // next test's `sent` when happy-dom delivers its mutations late.
    for (const watcher of started) watcher.stop();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function start(read = () => readMeetMicrophone(document)) {
    const observed = vi.fn(read);
    const watcher = createMeetWatcher({
      app: 'google-meet',
      target: document.body,
      read: observed,
      send: (reading) => sent.push(reading),
      createObserver: (callback) => new MutationObserver(callback),
    });
    watcher.start();
    started.push(watcher);
    return { watcher, read: observed };
  }

  it('sends the first reading at once', () => {
    start();
    expect(sent).toEqual([
      {
        app: 'google-meet',
        state: 'unmuted',
        detail: 'read',
        controlText: 'Turn off microphone (ctrl + d)',
        observedAt: 1_000_000,
      },
    ]);
  });

  it('coalesces a burst of DOM changes into one debounced report', async () => {
    const { read } = start();
    read.mockClear();
    setMuted(true);
    setMuted(false);
    setMuted(true);
    document.body.append(document.createElement('div'));
    await vi.advanceTimersByTimeAsync(debounceMs - 1);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      state: 'muted',
      controlText: 'Turn on microphone (ctrl + d)',
    });
  });

  it('sends nothing for changes that do not alter the reading', async () => {
    start();
    document.body.append(document.createElement('span'));
    toggle().setAttribute('title', 'Microphone');
    await vi.advanceTimersByTimeAsync(debounceMs + 10);
    expect(sent).toHaveLength(1);
  });

  it('repeats the reading as a heartbeat while nothing changes', async () => {
    start();
    await vi.advanceTimersByTimeAsync(heartbeatMs);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ state: 'unmuted', observedAt: 1_002_000 });
    await vi.advanceTimersByTimeAsync(heartbeatMs);
    expect(sent).toHaveLength(3);
  });

  it('catches a change the observer missed on the next poll', async () => {
    let state: 'muted' | 'unmuted' = 'unmuted';
    start(() => ({ state, detail: 'read', controlText: 'Microphone' }));
    state = 'muted';
    await vi.advanceTimersByTimeAsync(pollMs);
    expect(sent.at(-1)).toMatchObject({ state: 'muted' });
  });

  it('reports unknown when the toggle disappears or the call ends', async () => {
    start();
    toggle().remove();
    await vi.advanceTimersByTimeAsync(debounceMs);
    expect(sent.at(-1)).toMatchObject({
      state: 'unknown',
      detail: 'control-not-found',
      controlText: null,
    });
    document.querySelector('[aria-label="Leave call"]')!.remove();
    await vi.advanceTimersByTimeAsync(debounceMs);
    expect(sent.at(-1)).toMatchObject({ detail: 'not-in-call' });
  });

  it('stops observing, polling and sending when stopped', async () => {
    const { watcher } = start();
    watcher.stop();
    expect(watcher.running).toBe(false);
    setMuted(true);
    await vi.advanceTimersByTimeAsync(heartbeatMs * 3);
    expect(sent).toHaveLength(1);
  });
});
