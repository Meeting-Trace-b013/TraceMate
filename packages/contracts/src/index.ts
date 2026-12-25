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

/**
 * Microphone readiness timing (FR-039). The meeting room reports its
 * microphone readiness at least this often, and the API reads a report older
 * than the stale limit as unknown, so a closed or crashed room stops showing
 * Ready on its own. Keep both values here, as for recorder presence.
 */
export const microphoneReportIntervalMs = 15_000;
export const microphoneStaleAfterMs = 45_000;

/**
 * App presence (FEAT-08). A signed-in TraceMate tells the API it is running
 * at least this often, and the API reads an account whose last report is
 * older than the stale limit as offline. A meeting Host who is offline may
 * be replaced by the project Leader or Co-Leader; an online one may not.
 */
export const appPresenceIntervalMs = 5_000;
export const appStaleAfterMs = 45_000;
/**
 * The panel marks an account whose last report is older than this as having
 * lost its connection, so people see it long before `appStaleAfterMs`. One
 * missed report is not a lost connection. The mark decides nothing.
 */
export const connectionLostAfterMs = 12_000;
/**
 * How long a live meeting's Host may be silent before the API moves hosting
 * to someone else in the meeting (FR-048).
 */
export const hostGoneAfterMs = 60_000;

/**
 * The most stays in a meeting one attendance read returns (FEAT-09): the
 * latest ones, oldest first. A flaky connection can add many.
 */
export const attendanceIntervalLimit = 50;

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
