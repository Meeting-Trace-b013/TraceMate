import type {
  AccountBridge,
  DesktopResult,
  RegisterInput,
  SessionSummary,
  SignInInput,
} from '../../bridge';

export type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out'; notice: string | null }
  | { status: 'signed-in'; session: SessionSummary };

export interface AuthTimers {
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

export interface AuthController {
  getState(): AuthState;
  subscribe(listener: () => void): () => void;
  restore(): Promise<void>;
  signIn(input: SignInInput): Promise<DesktopResult<SessionSummary>>;
  register(input: RegisterInput): Promise<DesktopResult<SessionSummary>>;
  signOut(): Promise<void>;
  /**
   * Runs an account request. A signed-out result (expired or revoked session)
   * returns the app to sign-in with a notice.
   */
  run<T>(
    request: (bridge: AccountBridge) => Promise<DesktopResult<T>>,
  ): Promise<DesktopResult<T>>;
  dispose(): void;
}

export const sessionEndedNotice = 'Your session has ended. Sign in again.';
export const sessionExpiredNotice = 'Your session expired. Sign in again.';
export const bridgeMissingNotice =
  'Account features need the TraceMate desktop app. Restart TraceMate.';

/** setTimeout cannot wait longer than about 24.8 days. */
const maxTimerDelay = 2 ** 31 - 1;

const defaultTimers: AuthTimers = {
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createAuthController(
  bridge: AccountBridge | null,
  { timers = defaultTimers, now = Date.now } = {} as {
    timers?: AuthTimers;
    now?: () => number;
  },
): AuthController {
  let state: AuthState = bridge
    ? { status: 'loading' }
    : { status: 'signed-out', notice: bridgeMissingNotice };
  const listeners = new Set<() => void>();
  let expiryTimer: unknown = null;

  function set(next: AuthState): void {
    state = next;
    for (const listener of listeners) listener();
  }

  function stopExpiryTimer(): void {
    if (expiryTimer !== null) timers.clear(expiryTimer);
    expiryTimer = null;
  }

  function signedOut(notice: string | null): void {
    stopExpiryTimer();
    set({ status: 'signed-out', notice });
  }

  function expire(): void {
    signedOut(sessionExpiredNotice);
    // Main also drops the expired session when asked.
    void bridge?.getSession();
  }

  function signedIn(session: SessionSummary): void {
    stopExpiryTimer();
    const remaining = Date.parse(session.expiresAt) - now();
    if (!(remaining > 0)) {
      expire();
      return;
    }
    set({ status: 'signed-in', session });
    expiryTimer = timers.set(
      () => {
        expiryTimer = null;
        expire();
      },
      Math.min(remaining, maxTimerDelay),
    );
  }

  function settle(
    result: DesktopResult<SessionSummary>,
  ): DesktopResult<SessionSummary> {
    if (result.ok) signedIn(result.value);
    return result;
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async restore() {
      if (!bridge) return;
      const session = await bridge.getSession();
      if (session.status === 'signed-in') signedIn(session.session);
      else signedOut(null);
    },
    async signIn(input) {
      if (!bridge) return missingBridge();
      return settle(await bridge.signIn(input));
    },
    async register(input) {
      if (!bridge) return missingBridge();
      return settle(await bridge.register(input));
    },
    async signOut() {
      stopExpiryTimer();
      await bridge?.signOut();
      signedOut(null);
    },
    async run(request) {
      if (!bridge) return missingBridge();
      const result = await request(bridge);
      if (!result.ok && result.error.kind === 'signed-out') {
        signedOut(sessionEndedNotice);
      }
      return result;
    },
    dispose: stopExpiryTimer,
  };
}

function missingBridge(): DesktopResult<never> {
  return {
    ok: false,
    error: { kind: 'configuration', message: bridgeMissingNotice },
  };
}
