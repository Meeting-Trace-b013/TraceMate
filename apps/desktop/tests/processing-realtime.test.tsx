// @vitest-environment happy-dom

import type { ProcessingJob } from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopResult } from '../src/bridge';
import type { RealtimeSignal } from '../src/realtime';
import type { AuthController } from '../src/renderer/auth/auth-controller';
import {
  processingPollMs,
  processingSignalGapMs,
  useProcessingJob,
} from '../src/renderer/hooks/useProcessingJob';
import { meetingId, projectId } from './fakes/api';

const job = (over: Partial<ProcessingJob>): ProcessingJob =>
  ({
    id: '66666666-6666-4666-8666-666666666666',
    meetingId,
    status: 'running',
    currentStage: 'transcribing',
    progressPercent: 10,
    inputCoverage: 'complete',
    omissions: [],
    ...over,
  }) as ProcessingJob;

describe('the processing job follows realtime signals (ADR 038)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: ReturnType<typeof useProcessingJob>;
  const listeners = new Set<(signal: RealtimeSignal) => void>();
  const reads = vi.fn<() => Promise<DesktopResult<ProcessingJob | null>>>();

  // One controller for the whole run, as the app has. A new one per render
  // would restart the read loop each time.
  const controller = {
    run: (request: (bridge: unknown) => Promise<unknown>) =>
      request({ getLatestProcessingJob: (...args: []) => reads(...args) }),
  } as unknown as AuthController;

  function Probe() {
    latest = useProcessingJob(controller, meetingId, initial);
    return <p>{latest.job?.progressPercent}</p>;
  }
  const initial = job({ progressPercent: 10 });

  const emit = async (signal: RealtimeSignal) => {
    await act(async () => {
      for (const listener of [...listeners]) listener(signal);
      await Promise.resolve();
    });
  };
  const processing: RealtimeSignal = {
    kind: 'signal',
    topic: 'processing',
    projectId,
    meetingId,
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    reads.mockReset();
    listeners.clear();
    vi.stubGlobal('traceMate', {
      onRealtimeSignal: (listener: (signal: RealtimeSignal) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(() => root.render(<Probe />));
    // Past the minimum gap, which is measured from the last read.
    await act(() => vi.advanceTimersByTimeAsync(processingSignalGapMs));
  });
  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  it('reads at once for a signal about its meeting, long before the next tick', async () => {
    reads.mockResolvedValue({
      ok: true,
      value: job({ progressPercent: 60 }),
    });
    expect(reads).not.toHaveBeenCalled();
    await emit(processing);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads).toHaveBeenCalledTimes(1);
    expect(latest.job?.progressPercent).toBe(60);
    expect(processingPollMs).toBeGreaterThan(processingSignalGapMs);
  });

  it('ignores a signal about another meeting', async () => {
    reads.mockResolvedValue({ ok: true, value: job({}) });
    await emit({
      ...processing,
      meetingId: '77777777-7777-4777-8777-777777777777',
    });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(reads).not.toHaveBeenCalled();
  });

  it('turns a burst of signals into one read, then one more for what came during it', async () => {
    let finish!: (result: DesktopResult<ProcessingJob | null>) => void;
    reads.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    reads.mockResolvedValue({ ok: true, value: job({ progressPercent: 90 }) });
    // Signals before the read starts share it. Signals during it ask for one more.
    for (let count = 0; count < 5; count += 1) await emit(processing);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads).toHaveBeenCalledTimes(1);
    for (let count = 0; count < 5; count += 1) await emit(processing);
    expect(reads).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish({ ok: true, value: job({ progressPercent: 50 }) });
      await Promise.resolve();
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(processingSignalGapMs));
    expect(reads).toHaveBeenCalledTimes(2);
    expect(latest.job?.progressPercent).toBe(90);
  });

  it('keeps the timed read as a fallback when no signal comes', async () => {
    reads.mockResolvedValue({ ok: true, value: job({ progressPercent: 30 }) });
    await act(() => vi.advanceTimersByTimeAsync(processingPollMs));
    expect(reads).toHaveBeenCalledTimes(1);
    expect(latest.job?.progressPercent).toBe(30);
  });
});
