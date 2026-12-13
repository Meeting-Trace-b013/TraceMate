export const healthPath = '/api/v1/health';

/** Server time sample for clock alignment (FR-026, ADR 010). */
export const serverTimePath = '/api/v1/time';

/**
 * Recorder presence timing (FR-019, ADR 028). The desktop reports every
 * interval. The API derives `no_signal` when a report is more than the timeout
 * old, so exactly the timeout still counts as a live report. Keep both values
 * here so the client cadence and the server rule cannot drift apart.
 */
export const recorderHeartbeatIntervalMs = 5_000;
export const recorderNoSignalAfterMs = 20_000;

export interface HealthResponseV1 {
  status: 'ok';
  version: string;
  timestamp: string;
}

export function isHealthResponseV1(value: unknown): value is HealthResponseV1 {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    value.status === 'ok' &&
    'version' in value &&
    typeof value.version === 'string' &&
    value.version.trim() !== '' &&
    'timestamp' in value &&
    typeof value.timestamp === 'string' &&
    isUtcTimestamp(value.timestamp)
  );
}

function isUtcTimestamp(value: string): boolean {
  const milliseconds = Date.parse(value);
  return (
    Number.isFinite(milliseconds) &&
    new Date(milliseconds).toISOString() === value
  );
}

export type * from './system.js';
