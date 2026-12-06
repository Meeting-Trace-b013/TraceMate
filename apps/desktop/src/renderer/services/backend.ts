import type { BackendHealth } from '../../bridge';

export async function checkConnection(): Promise<BackendHealth> {
  try {
    if (window.traceMate) return await window.traceMate.checkBackend();
  } catch (error) {
    console.error('TraceMate desktop bridge error:', error);
  }

  return {
    status: 'unavailable',
    message:
      'The desktop connection could not be checked. Restart TraceMate and try again.',
  };
}
