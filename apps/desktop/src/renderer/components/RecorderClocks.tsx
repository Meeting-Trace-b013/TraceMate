import { useEffect, useRef, useState } from 'react';
import type { RecorderSnapshot } from '../../recorder';
import { formatRecordedTime } from '../audio/recording-timer';

const tickMs = 250;

/**
 * Elapsed session time for display. Main reports elapsed time with every
 * audio batch and state change, so the reports stop while recording is
 * paused even though elapsed time includes pauses (ADR 024). Between reports
 * the display counts on from the last one with the page's monotonic clock.
 * Every report re-anchors it, it never shows less than it already showed for
 * the same session, and it only counts while main says the session is
 * recording or paused. Captured audio is never estimated.
 */
export function useLiveElapsed(
  reportedMs: number,
  running: boolean,
  sessionKey: string | null,
): number {
  const anchor = useRef({ key: sessionKey, reported: reportedMs, at: 0 });
  const [ticked, setTicked] = useState<{
    key: string | null;
    value: number;
  } | null>(null);

  useEffect(() => {
    anchor.current = {
      key: sessionKey,
      reported: reportedMs,
      at: performance.now(),
    };
  }, [sessionKey, reportedMs]);

  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => {
      const { key, reported, at } = anchor.current;
      const value = reported + Math.max(0, performance.now() - at);
      setTicked((previous) => ({
        key,
        value: Math.max(previous?.key === key ? previous.value : 0, value),
      }));
    }, tickMs);
    return () => clearInterval(timer);
  }, [running]);

  if (!running || !ticked || ticked.key !== sessionKey) return reportedMs;
  return Math.max(reportedMs, ticked.value);
}

function Clock({
  label,
  note,
  milliseconds,
  active,
}: {
  label: string;
  note: string;
  milliseconds: number;
  active: boolean;
}) {
  return (
    <div className="recorder-clock" data-active={active || undefined}>
      <dt>{label}</dt>
      <dd className="recorder-clock-value">
        <time dateTime={`PT${Math.floor(Math.max(0, milliseconds) / 1000)}S`}>
          {formatRecordedTime(milliseconds)}
        </time>
      </dd>
      <dd className="recorder-clock-note">{note}</dd>
    </div>
  );
}

/**
 * The two clocks, kept apart on purpose: Elapsed runs from Start through
 * every pause, and Captured audio counts only the samples main accepted.
 * Neither sits in a live region, so a screen reader is not flooded.
 */
export function RecorderClocks({
  snapshot,
  ownSession,
}: {
  snapshot: RecorderSnapshot;
  ownSession: boolean;
}) {
  const open =
    ownSession &&
    (snapshot.status === 'recording' || snapshot.status === 'paused');
  const elapsed = useLiveElapsed(
    ownSession ? snapshot.elapsedMs : 0,
    open,
    ownSession ? (snapshot.session?.sessionId ?? null) : null,
  );
  return (
    <dl className="recorder-clocks">
      <Clock
        label="Elapsed"
        note="Since you started, pauses included"
        milliseconds={elapsed}
        active={open}
      />
      <Clock
        label="Captured audio"
        note="Saved from your microphone, pauses excluded"
        milliseconds={ownSession ? snapshot.recordedMs : 0}
        active={ownSession && snapshot.status === 'recording'}
      />
    </dl>
  );
}
