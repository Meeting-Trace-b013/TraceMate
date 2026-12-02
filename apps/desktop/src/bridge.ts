export const checkBackendChannel = 'tracemate:check-backend';

export type BackendHealth =
  | { status: 'connected'; version: string }
  | { status: 'unavailable'; message: string };

export interface DesktopBridge {
  checkBackend(): Promise<BackendHealth>;
}
