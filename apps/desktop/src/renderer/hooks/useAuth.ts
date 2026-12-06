import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  createAuthController,
  type AuthController,
} from '../auth/auth-controller';

/** Owns the renderer's auth state. The session token never reaches it. */
export function useAuth() {
  const [controller] = useState<AuthController>(() =>
    createAuthController(window.traceMate ?? null),
  );
  const state = useSyncExternalStore(controller.subscribe, controller.getState);

  useEffect(() => {
    void controller.restore();
    return () => controller.dispose();
  }, [controller]);

  return { state, controller };
}
