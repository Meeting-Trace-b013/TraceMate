import { useCallback, useEffect, useState } from 'react';
import type { PolicySet } from '@tracemate/contracts';

export type PoliciesState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; policies: PolicySet }
  | { status: 'error'; message: string };

const unavailable = 'TraceMate could not load the Terms and Privacy Policy.';

/**
 * The current Terms, Privacy Policy and recording consent text (ADR 037).
 * `reload` asks again, for a retry or after the server says the text changed.
 */
export function usePolicies(
  load: () => Promise<
    { ok: true; value: PolicySet } | { ok: false; error: { message: string } }
  >,
  enabled = true,
) {
  const [state, setState] = useState<PoliciesState>({
    status: enabled ? 'loading' : 'idle',
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setState({ status: 'loading' });
    load()
      .then((result) => {
        if (!current) return;
        setState(
          result.ok
            ? { status: 'ready', policies: result.value }
            : { status: 'error', message: result.error.message },
        );
      })
      .catch(() => {
        if (current) setState({ status: 'error', message: unavailable });
      });
    return () => {
      current = false;
    };
    // `load` is a stable bridge call; only a retry should fetch again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, enabled]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return { state, reload };
}
