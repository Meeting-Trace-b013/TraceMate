export const healthPath = '/api/v1/health';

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
