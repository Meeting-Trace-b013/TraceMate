/**
 * A withdrawal of recording consent made on this computer (ADR 037, FEAT-03).
 * Main turns the microphone off before it calls `withdraw`, so no audio is
 * captured after the decision. The withdrawal is kept in the journal until
 * the server has it: it survives a restart and is never lost offline. It is
 * sent with its stored Idempotency-Key and decision time, so a retry is the
 * same request and closes the consent windows at the moment the person
 * decided. While one is kept for an account, this computer does not record
 * for it (`pending`), although the server still shows consent.
 *
 * Uploads never wait for it. Audio captured before the decision is kept and
 * processed (C4), and none is captured after it.
 */
import { randomUUID } from 'node:crypto';
import type {
  RecordingConsentChange,
  RecordingConsentStatus,
} from '@tracemate/contracts';
import type { DesktopResult } from '../../bridge';
import type { UploadAccount } from '../account-service';
import {
  defaultBackoff,
  nextRetryDelayMs,
  type BackoffSettings,
} from './retry-policy';
import type { PendingWithdrawal, UploadJournal } from './upload-journal';

/** What the log may hold: an event, a failure kind and an attempt count. */
export interface ConsentOutboxLogEvent {
  event: 'withdrawal_delivered' | 'withdrawal_pending';
  kind?: string;
  attempts?: number;
}

export interface ConsentOutboxOptions {
  /** The pinned API origin. Null disables delivery. */
  apiOrigin: string | null;
  journal: () => Promise<UploadJournal>;
  accounts: { current(): Promise<UploadAccount | null> };
  send(
    change: RecordingConsentChange,
    requestId: string,
  ): Promise<DesktopResult<RecordingConsentStatus>>;
  now?: () => number;
  random?: () => number;
  newKey?: () => string;
  backoff?: BackoffSettings;
  /** A kept withdrawal reached the server. */
  onDelivered?: () => void;
  log?: (event: ConsentOutboxLogEvent) => void;
}

export interface ConsentOutbox {
  /** Opens the journal and sends what an earlier run kept. */
  start(): Promise<void>;
  /**
   * Keeps a withdrawal and sends it. The value is the server's answer, or null
   * when the withdrawal is kept to be sent later. An earlier kept withdrawal
   * stays and is the one sent: it closed the windows earlier.
   */
  withdraw(
    accountId: string,
    decidedAt: string | null,
  ): Promise<DesktopResult<RecordingConsentStatus | null>>;
  /** Sends the signed-in account's kept withdrawal now. True when none is left. */
  flush(): Promise<boolean>;
  /**
   * Whether a withdrawal for this account has not reached the server yet.
   * True until the journal has been read, so recording waits for it.
   */
  pending(accountId: string): boolean;
  /** Sign-in or account switch: tries the new account's withdrawal. */
  accountChanged(): void;
  hintNetworkOnline(): void;
  dispose(): void;
}

interface Sent {
  /** A withdrawal is still kept for the signed-in account. */
  left: boolean;
  /** The server's answer, or null when nothing was sent. */
  result: DesktopResult<RecordingConsentStatus> | null;
}

export function createConsentOutbox(
  options: ConsentOutboxOptions,
): ConsentOutbox {
  const {
    apiOrigin,
    accounts,
    send,
    now = () => Date.now(),
    random = Math.random,
    newKey = () => randomUUID(),
    backoff = defaultBackoff,
    onDelivered,
    log,
  } = options;
  let journalRef: UploadJournal | null = null;
  const kept = new Set<string>();
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sending: Promise<Sent> | null = null;
  let disposed = false;

  const emitLog = (event: ConsentOutboxLogEvent) => {
    try {
      log?.(event);
    } catch {
      // Logging must never affect a withdrawal.
    }
  };

  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function retryLater() {
    if (disposed) return;
    clearTimer();
    failures += 1;
    timer = setTimeout(
      () => {
        timer = null;
        void deliver();
      },
      nextRetryDelayMs(failures, random, backoff),
    );
    timer.unref?.();
  }

  function body(withdrawal: PendingWithdrawal): RecordingConsentChange {
    return withdrawal.decidedAt
      ? { decision: 'withdrawn', decidedAt: withdrawal.decidedAt }
      : { decision: 'withdrawn' };
  }

  /** Sends the signed-in account's kept withdrawal once. */
  async function sendOnce(): Promise<Sent> {
    const journal = journalRef;
    if (!journal || !apiOrigin || disposed) return { left: true, result: null };
    const account = await accounts.current();
    if (!account?.isCurrent()) return { left: true, result: null };
    const withdrawal = journal.withdrawal(apiOrigin, account.userId);
    if (!withdrawal) {
      kept.delete(account.userId);
      return { left: false, result: null };
    }
    let result: DesktopResult<RecordingConsentStatus>;
    try {
      result = await send(body(withdrawal), withdrawal.requestId);
    } catch {
      result = {
        ok: false,
        error: { kind: 'network', message: 'The request failed.' },
      };
    }
    if (result.ok) {
      journal.clearWithdrawal(apiOrigin, account.userId, withdrawal.requestId);
      kept.delete(account.userId);
      failures = 0;
      clearTimer();
      emitLog({ event: 'withdrawal_delivered' });
      try {
        onDelivered?.();
      } catch {
        // A failed broadcast must not undo the delivery.
      }
      return { left: false, result };
    }
    emitLog({
      event: 'withdrawal_pending',
      kind: result.error.kind,
      attempts: failures + 1,
    });
    // A sign-out is resumed by the next sign-in. Every other failure is tried
    // again with backoff, until the server has the withdrawal.
    if (result.error.kind !== 'signed-out') retryLater();
    return { left: true, result };
  }

  /** One send at a time. A caller that finds one under way waits for it. */
  function deliver(): Promise<Sent> {
    sending ??= sendOnce().finally(() => {
      sending = null;
    });
    return sending;
  }

  return {
    async start() {
      journalRef = await options.journal();
      if (!apiOrigin) return;
      const account = await accounts.current();
      if (account && journalRef.withdrawal(apiOrigin, account.userId))
        kept.add(account.userId);
      await deliver();
    },

    async withdraw(accountId, decidedAt) {
      const journal = journalRef ?? (await options.journal());
      journalRef = journal;
      if (!apiOrigin)
        return {
          ok: false,
          error: {
            kind: 'configuration',
            message: 'TraceMate has no server address.',
          },
        };
      journal.setWithdrawal(apiOrigin, accountId, {
        requestId: newKey(),
        decidedAt,
        requestedAt: new Date(now()).toISOString(),
      });
      kept.add(accountId);
      // A send under way may predate this withdrawal: send after it.
      if (sending) await sending;
      const { left, result } = await deliver();
      if (!left && result?.ok) return { ok: true, value: result.value };
      if (result && !result.ok && result.error.kind === 'signed-out')
        return result;
      // Kept, or sent by the earlier send: the caller reads the state again.
      return { ok: true, value: null };
    },

    async flush() {
      if (sending) await sending;
      return !(await deliver()).left;
    },

    pending(accountId) {
      return !journalRef || kept.has(accountId);
    },

    accountChanged() {
      failures = 0;
      clearTimer();
      void (async () => {
        const journal = journalRef;
        const account = await accounts.current();
        if (!journal || !apiOrigin || !account) return;
        if (journal.withdrawal(apiOrigin, account.userId))
          kept.add(account.userId);
        await deliver();
      })();
    },

    hintNetworkOnline() {
      if (!timer) return;
      clearTimer();
      void deliver();
    },

    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
