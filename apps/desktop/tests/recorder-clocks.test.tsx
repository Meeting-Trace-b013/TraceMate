// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idleRecorderSnapshot } from '../src/recorder';
import {
  RecorderClocks,
  useLiveElapsed,
} from '../src/renderer/components/RecorderClocks';
import { participantId } from './fakes/api';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const session = {
  sessionId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
  participantId,
  startedAt: '2026-12-08T10:00:00.000Z',
  clockUncertaintyMs: 50,
  chunkDurationMs: 10_000,
};

describe('recorder clocks', () => {
  it('labels elapsed time and captured audio apart', () => {
    const markup = renderToStaticMarkup(
      <RecorderClocks
        snapshot={{
          ...idleRecorderSnapshot,
          status: 'recording',
          session,
          elapsedMs: 125_000,
          recordedMs: 95_000,
        }}
        ownSession
      />,
    );
    const host = document.createElement('div');
    host.innerHTML = markup;
    const clocks = [...host.querySelectorAll('.recorder-clock')].map(
      (clock) => ({
        label: clock.querySelector('dt')?.textContent,
        value: clock.querySelector('time')?.textContent,
        dateTime: clock.querySelector('time')?.getAttribute('datetime'),
        note: clock.querySelector('.recorder-clock-note')?.textContent,
        active: clock.hasAttribute('data-active'),
      }),
    );
    expect(clocks).toEqual([
      {
        label: 'Elapsed',
        value: '00:02:05',
        dateTime: 'PT125S',
        note: 'Since you started, pauses included',
        active: true,
      },
      {
        label: 'Captured audio',
        value: '00:01:35',
        dateTime: 'PT95S',
        note: 'Saved from your microphone, pauses excluded',
        active: true,
      },
    ]);
    // The clocks are not a live region.
    expect(markup).not.toMatch(/role="(status|timer)"|aria-live/u);
  });

  it('shows zero for another participant’s session', () => {
    const markup = renderToStaticMarkup(
      <RecorderClocks
        snapshot={{
          ...idleRecorderSnapshot,
          status: 'recording',
          session,
          elapsedMs: 9_000,
          recordedMs: 9_000,
        }}
        ownSession={false}
      />,
    );
    expect(markup.match(/00:00:00/gu)).toHaveLength(2);
    expect(markup).not.toContain('data-active');
  });

  it('marks captured audio inactive while paused', () => {
    const markup = renderToStaticMarkup(
      <RecorderClocks
        snapshot={{
          ...idleRecorderSnapshot,
          status: 'paused',
          session,
          pauseReason: 'manual',
          elapsedMs: 9_000,
          recordedMs: 5_000,
        }}
        ownSession
      />,
    );
    expect(markup.match(/data-active="true"/gu)).toHaveLength(1);
  });
});

describe('useLiveElapsed', () => {
  let container: HTMLDivElement;
  let root: Root;
  let now = 0;
  const shown: number[] = [];

  function Probe(props: {
    reported: number;
    running: boolean;
    sessionKey: string | null;
  }) {
    const value = useLiveElapsed(
      props.reported,
      props.running,
      props.sessionKey,
    );
    shown.push(value);
    return <span>{value}</span>;
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    now = 1_000;
    shown.length = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const render = (reported: number, running: boolean, sessionKey = 'a') =>
    act(() =>
      root.render(
        <Probe reported={reported} running={running} sessionKey={sessionKey} />,
      ),
    );
  const value = () => Number(container.textContent);
  const advance = (ms: number) =>
    act(() => {
      now += ms;
      vi.advanceTimersByTime(ms);
    });

  it('counts on between reports while a session is open', () => {
    // Regression: main sends nothing while paused, so Elapsed jumped.
    render(4_000, true);
    expect(value()).toBe(4_000);
    advance(1_000);
    expect(value()).toBe(5_000);
    advance(2_500);
    expect(value()).toBe(7_500);
  });

  it('re-anchors on every report and never goes backwards', () => {
    render(4_000, true);
    advance(1_000);
    expect(value()).toBe(5_000);
    // A late report below what is shown keeps the shown value.
    render(4_900, true);
    expect(value()).toBe(5_000);
    advance(500);
    expect(value()).toBe(5_400);
    render(6_000, true);
    expect(value()).toBe(6_000);
  });

  it('shows the report as is when not running', () => {
    render(4_000, false);
    advance(3_000);
    expect(value()).toBe(4_000);
  });

  it('starts again from a new session’s report', () => {
    render(9_000, true, 'a');
    advance(1_000);
    expect(value()).toBe(10_000);
    render(0, true, 'b');
    expect(value()).toBe(0);
    advance(250);
    expect(value()).toBe(250);
  });

  it('stops counting when the session stops', () => {
    render(4_000, true);
    advance(1_000);
    render(4_200, false);
    expect(value()).toBe(4_200);
    advance(1_000);
    expect(value()).toBe(4_200);
    expect(shown.every((item) => Number.isFinite(item))).toBe(true);
  });
});
