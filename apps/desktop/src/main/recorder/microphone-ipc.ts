import {
  disableMicrophoneChannel,
  enableMicrophoneChannel,
  privacyHoldCode,
  privacyStopChannel,
  recordAgainChannel,
  type DesktopResult,
  type RecordingScope,
} from '../../bridge';
import { isEntityId, type IpcHandler } from '../account-ipc';

/** Where a hold is kept: the local journal (schema v9). */
export interface PrivacyHoldStorage {
  setPrivacyHold(origin: string, accountId: string, meetingId: string): void;
  privacyHeld(origin: string, accountId: string, meetingId: string): boolean;
  clearPrivacyHold(origin: string, accountId: string, meetingId: string): void;
}

/** The signed-in person a hold belongs to, on this server. */
export interface PrivacyHoldOwner {
  apiOrigin: string;
  accountId: string;
}

/**
 * The participant's Privacy stop for each meeting (FR-040, FR-008). The
 * meeting room starts the microphone by itself once the Host's group
 * recording is on, so a stop must outlast that start, a new group recording
 * window, leaving and reopening the room, a microphone change and a restart.
 * Only the participant's Record again lifts it. A hold belongs to one
 * account on one server, so another account on this computer is unaffected.
 *
 * It is written to the journal, and also kept in memory from the moment of
 * the stop, so it applies at once even if the write is slow or fails.
 * A hold that cannot be read counts as held: the microphone stays closed.
 */
export interface PrivacyHolds {
  hold(meetingId: string): Promise<void>;
  release(meetingId: string): Promise<void>;
  held(meetingId: string): Promise<boolean>;
}

export function createPrivacyHolds({
  storage,
  owner,
}: {
  storage(): Promise<PrivacyHoldStorage>;
  owner(): Promise<PrivacyHoldOwner | null>;
}): PrivacyHolds {
  const recent = new Set<string>();
  // Meetings whose stop is being written: held from the first moment, before
  // the account lookup finishes.
  const stopping = new Map<string, number>();
  async function keyOf(meetingId: string) {
    const who = await owner();
    if (!who) return null;
    const meeting = meetingId.toLowerCase();
    return {
      who,
      meeting,
      memory: JSON.stringify([who.apiOrigin, who.accountId, meeting]),
    };
  }
  return {
    async hold(meetingId) {
      const meeting = meetingId.toLowerCase();
      stopping.set(meeting, (stopping.get(meeting) ?? 0) + 1);
      try {
        const key = await keyOf(meetingId);
        if (!key) return;
        recent.add(key.memory);
        (await storage()).setPrivacyHold(
          key.who.apiOrigin,
          key.who.accountId,
          key.meeting,
        );
      } finally {
        const left = (stopping.get(meeting) ?? 1) - 1;
        if (left > 0) stopping.set(meeting, left);
        else stopping.delete(meeting);
      }
    },
    async release(meetingId) {
      const key = await keyOf(meetingId);
      if (!key) return;
      (await storage()).clearPrivacyHold(
        key.who.apiOrigin,
        key.who.accountId,
        key.meeting,
      );
      recent.delete(key.memory);
    },
    async held(meetingId) {
      if (stopping.has(meetingId.toLowerCase())) return true;
      const key = await keyOf(meetingId);
      // Signed out: the consent check refuses and says so.
      if (!key) return false;
      if (recent.has(key.memory)) return true;
      return (await storage()).privacyHeld(
        key.who.apiOrigin,
        key.who.accountId,
        key.meeting,
      );
    },
  };
}

/** What main does to open or close the meeting microphone lease. */
export interface MicrophoneControl {
  enable(scope: RecordingScope): Promise<DesktopResult<null>>;
  disable(scope: RecordingScope): Promise<void>;
}

const invalid: DesktopResult<null> = {
  ok: false,
  error: { kind: 'invalid-input', message: 'The request is invalid.' },
};

const heldResult: DesktopResult<null> = {
  ok: false,
  error: {
    kind: 'conflict',
    code: privacyHoldCode,
    message:
      'Privacy stop is on for this meeting. Select Record again to record.',
  },
};

const unreadable: DesktopResult<null> = {
  ok: false,
  error: {
    kind: 'storage',
    message:
      'TraceMate could not read its recording journal on this computer, so the microphone stays off.',
  },
};

/** Unreadable counts as held. */
async function isHeld(holds: PrivacyHolds, meetingId: string) {
  return holds.held(meetingId).catch(() => null);
}

function scopeOf(
  meetingId: unknown,
  participantId: unknown,
): RecordingScope | null {
  return isEntityId(meetingId) && isEntityId(participantId)
    ? { meetingId, participantId }
    : null;
}

/**
 * The meeting microphone channels. Register them with
 * `registerTrustedHandlers`, which checks the sender first, so only the
 * app's own renderer can enable, stop or lift a hold.
 */
export function createMicrophoneHandlers(
  control: MicrophoneControl,
  holds: PrivacyHolds,
): Record<string, IpcHandler> {
  async function enable(scope: RecordingScope): Promise<DesktopResult<null>> {
    const result = await control.enable(scope);
    // A Privacy stop that arrived while the consent check ran wins: the
    // lease it granted closes again before anything is recorded.
    if (result.ok) {
      const held = await isHeld(holds, scope.meetingId);
      if (held !== false) {
        await control.disable(scope);
        return held === null ? unreadable : heldResult;
      }
    }
    return result;
  }

  return {
    [enableMicrophoneChannel]: async (meetingId, participantId) => {
      const scope = scopeOf(meetingId, participantId);
      if (!scope) return invalid;
      const held = await isHeld(holds, scope.meetingId);
      if (held === null) return unreadable;
      if (held) return heldResult;
      return enable(scope);
    },
    [disableMicrophoneChannel]: async (meetingId, participantId) => {
      const scope = scopeOf(meetingId, participantId);
      if (scope) await control.disable(scope);
    },
    [privacyStopChannel]: async (meetingId, participantId) => {
      const scope = scopeOf(meetingId, participantId);
      if (!scope) return;
      // The microphone closes even if the journal cannot be written.
      const holding = holds.hold(scope.meetingId).catch(() => undefined);
      await control.disable(scope);
      await holding;
    },
    [recordAgainChannel]: async (meetingId, participantId) => {
      const scope = scopeOf(meetingId, participantId);
      if (!scope) return invalid;
      try {
        await holds.release(scope.meetingId);
      } catch {
        return unreadable;
      }
      return enable(scope);
    },
  };
}
