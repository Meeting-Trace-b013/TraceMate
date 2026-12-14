import type { DesktopError, DesktopResult } from '../../bridge';
import type { AuthController, ControlledBridge } from '../auth/auth-controller';

export function runProjectRequest<T>(
  controller: AuthController,
  request: (bridge: ControlledBridge) => Promise<DesktopResult<T>>,
): Promise<DesktopResult<T>> {
  return controller.run(request).catch(() => ({
    ok: false,
    error: {
      kind: 'invalid-response',
      message:
        'TraceMate could not complete the request. Try again or restart the app.',
    },
  }));
}

export function deniesProjectAccess(error: DesktopError): boolean {
  return (
    error.kind === 'signed-out' ||
    error.kind === 'forbidden' ||
    error.code === 'project_not_found' ||
    error.code === 'meeting_not_found'
  );
}
