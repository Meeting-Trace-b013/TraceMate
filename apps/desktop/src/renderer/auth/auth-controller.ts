import type { PolicySet } from '@tracemate/contracts';
import type {
  AccountBridge,
  DesktopResult,
  FinalizeBridge,
  ReviewsBridge,
  TasksBridge,
  ResultsBridge,
  RegisterInput,
  SessionSummary,
  SignInInput,
} from '../../bridge';

export type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out'; notice: string | null }
  | { status: 'signing-out' }
  | { status: 'signed-in'; session: SessionSummary; generation: number };

export interface AuthTimers {
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

/** The request methods the controller runs on the signed-in account. */
export type ControlledBridge = AccountBridge &
  FinalizeBridge &
  ResultsBridge &
  TasksBridge &
  ReviewsBridge;

export interface AuthController {
  getState(): AuthState;
  subscribe(listener: () => void): () => void;
  restore(): Promise<void>;
  signIn(input: SignInInput): Promise<DesktopResult<SessionSummary>>;
  register(input: RegisterInput): Promise<DesktopResult<SessionSummary>>;
  signOut(): Promise<void>;
  /** The current legal text. Public, so it works before sign-in. */
  getPolicies(): Promise<DesktopResult<PolicySet>>;
  /**
   * Runs an account request. A signed-out result (expired or revoked session)
   * returns the app to sign-in with a notice.
   */
  run<T>(
    request: (bridge: ControlledBridge) => Promise<DesktopResult<T>>,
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
  bridge: ControlledBridge | null,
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
  let generation = 0;
  let authenticating = false;

  function set(next: AuthState): void {
    state = next;
    for (const listener of listeners) listener();
  }

  function stopExpiryTimer(): void {
    if (expiryTimer !== null) timers.clear(expiryTimer);
    expiryTimer = null;
  }

  function signedOut(notice: string | null): void {
    generation += 1;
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
    const current = ++generation;
    expiryTimer = timers.set(
      () => {
        if (current !== generation) return;
        expiryTimer = null;
        expire();
      },
      Math.min(remaining, maxTimerDelay),
    );
    set({ status: 'signed-in', session, generation: current });
  }

  async function authenticate(
    request: (account: AccountBridge) => Promise<DesktopResult<SessionSummary>>,
  ): Promise<DesktopResult<SessionSummary>> {
    if (!bridge) return missingBridge();
    if (authenticating || state.status === 'signing-out') {
      return {
        ok: false,
        error: {
          kind: 'conflict',
          message: 'An account change is in progress.',
        },
      };
    }
    authenticating = true;
    const current = generation;
    try {
      const result = await request(bridge);
      if (current !== generation) return endedSession();
      if (result.ok) signedIn(result.value);
      else if (state.status === 'loading') signedOut(null);
      return result;
    } finally {
      authenticating = false;
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async restore() {
      if (!bridge || state.status !== 'loading') return;
      const current = generation;
      const session = await bridge.getSession();
      if (current !== generation || authenticating) return;
      if (session.status === 'signed-in') signedIn(session.session);
      else signedOut(null);
    },
    signIn(input) {
      return authenticate((account) => account.signIn(input));
    },
    register(input) {
      return authenticate((account) => account.register(input));
    },
    getPolicies() {
      return bridge ? bridge.getPolicies() : Promise.resolve(missingBridge());
    },
    async signOut() {
      if (!bridge || state.status !== 'signed-in') return;
      const current = ++generation;
      stopExpiryTimer();
      set({ status: 'signing-out' });
      // Discard the workspace before waiting for main to revoke the session.
      const result = await bridge.signOut().catch(() => null);
      if (current === generation) {
        signedOut(result?.ok ? null : 'TraceMate could not confirm sign-out.');
      }
    },
    async run(request) {
      if (!bridge) return missingBridge();
      if (state.status !== 'signed-in') return endedSession();
      const current = generation;
      const result = await request(bridge);
      if (current !== generation) return endedSession();
      if (!result.ok && result.error.kind === 'signed-out') {
        signedOut(sessionEndedNotice);
      }
      return result;
    },
    dispose() {
      generation += 1;
      stopExpiryTimer();
    },
  };
}

function endedSession(): DesktopResult<never> {
  return {
    ok: false,
    error: { kind: 'signed-out', message: sessionEndedNotice },
  };
}

function missingBridge(): DesktopResult<never> {
  return {
    ok: false,
    error: { kind: 'configuration', message: bridgeMissingNotice },
  };
}
