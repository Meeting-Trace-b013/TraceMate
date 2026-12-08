import { formatRecordedTime } from '../audio/recording-timer';

export function RecordedTime({
  elapsedMs,
  label = 'Captured',
}: {
  elapsedMs: number;
  label?: string;
}) {
  const text = formatRecordedTime(elapsedMs);
  return (
    <p className="recorded-time">
      <span className="recorded-time-label">{label}</span>
      <time dateTime={`PT${Math.floor(Math.max(0, elapsedMs) / 1000)}S`}>
        {text}
      </time>
    </p>
  );
}
