import type { DesktopBridge, MicrophoneAccess } from '../../bridge';
import {
  chooseMicrophone,
  compareMicrophones,
  listMicrophones,
  type DeviceInfoLike,
  type MicrophoneOption,
} from './devices';
import { describeMicrophoneError, type MicrophoneError } from './errors';
import {
  silentReading,
  type LevelMeter,
  type LevelReading,
} from './level-meter';
import {
  loadSavedMicrophone,
  saveMicrophone,
  type PreferenceStorage,
} from './preference';

export interface MediaDevicesLike {
  enumerateDevices(): Promise<DeviceInfoLike[]>;
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  addEventListener(type: 'devicechange', listener: () => void): void;
  removeEventListener(type: 'devicechange', listener: () => void): void;
}

export type AccessBridge = Pick<
  DesktopBridge,
  'getMicrophoneAccess' | 'requestMicrophoneAccess' | 'openMicrophoneSettings'
>;

export type PickerStatus =
  | 'checking'
  | 'needs-access'
  | 'blocked'
  | 'opening'
  | 'live'
  | 'no-device'
  | 'error';

export interface PickerState {
  status: PickerStatus;
  access: MicrophoneAccess;
  devices: MicrophoneOption[];
  selectedId: string | null;
  /** A short, non-error explanation such as a fallback or new device. */
  notice: string | null;
  error: MicrophoneError | null;
  reading: LevelReading;
}

export interface PickerDependencies {
  mediaDevices: MediaDevicesLike | null;
  storage: PreferenceStorage;
  bridge: AccessBridge | null;
  startMeter(
    stream: MediaStream,
    onReading: (reading: LevelReading) => void,
  ): LevelMeter;
}

export interface MicrophonePicker {
  getState(): PickerState;
  subscribe(listener: () => void): () => void;
  start(): Promise<void>;
  select(deviceId: string): Promise<void>;
  requestAccess(): Promise<void>;
  openSettings(): Promise<void>;
  /** Release the stream and AudioContext and stop listening for devices. */
  dispose(): Promise<void>;
}

const unknownAccess: MicrophoneAccess = {
  status: 'unknown',
  canRequest: false,
  canOpenSettings: false,
};

const blockedByOs: MicrophoneError = {
  kind: 'blocked',
  message:
    'Your system is blocking microphone access for TraceMate. Allow it in the system privacy settings, then check again.',
};

const noMicrophone: MicrophoneError = {
  kind: 'missing',
  message: 'No microphone was found. Connect one to continue.',
};

/** Raw input for metering. Task 2.9 decides the capture constraints. */
export function microphoneConstraints(
  deviceId: string | null,
): MediaStreamConstraints {
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
    video: false,
  };
}

function labelFor(options: readonly MicrophoneOption[], id: string | null) {
  return options.find((option) => option.deviceId === id)?.label ?? null;
}

export const initialPickerState: PickerState = {
  status: 'checking',
  access: unknownAccess,
  devices: [],
  selectedId: null,
  notice: null,
  error: null,
  reading: silentReading,
};

export function createMicrophonePicker(
  dependencies: PickerDependencies,
): MicrophonePicker {
  const { mediaDevices, storage, bridge, startMeter } = dependencies;
  const listeners = new Set<() => void>();
  let state: PickerState = initialPickerState;

  let stream: MediaStream | null = null;
  let meter: LevelMeter | null = null;
  let removeEndedListener: (() => void) | null = null;
  let generation = 0;
  let listening = false;
  let disposed = false;
  let queue: Promise<void> = Promise.resolve();

  function update(patch: Partial<PickerState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function enqueue(task: () => Promise<void>): Promise<void> {
    queue = queue.then(async () => {
      if (disposed) return;
      try {
        await task();
      } catch (error) {
        await release();
        if (!disposed)
          update({
            status: 'error',
            reading: silentReading,
            error: describeMicrophoneError(error),
          });
      }
    });
    return queue;
  }

  async function release(): Promise<void> {
    const currentMeter = meter;
    const currentStream = stream;
    meter = null;
    stream = null;
    removeEndedListener?.();
    removeEndedListener = null;
    for (const track of currentStream?.getTracks() ?? []) track.stop();
    await currentMeter?.stop().catch(() => undefined);
  }

  async function readDevices(): Promise<MicrophoneOption[]> {
    if (!mediaDevices) return [];
    const devices = listMicrophones(await mediaDevices.enumerateDevices());
    if (!disposed) update({ devices });
    return devices;
  }

  async function open(deviceId: string | null, notice: string | null) {
    const token = ++generation;
    await release();
    if (disposed || token !== generation || !mediaDevices) return;
    update({
      status: 'opening',
      selectedId: deviceId,
      notice,
      error: null,
      reading: silentReading,
    });

    let opened: MediaStream;
    try {
      opened = await mediaDevices.getUserMedia(microphoneConstraints(deviceId));
    } catch (error) {
      if (disposed || token !== generation) return;
      const described = describeMicrophoneError(error);
      update({
        status: described.kind === 'blocked' ? 'blocked' : 'error',
        error: described,
      });
      return;
    }

    if (disposed || token !== generation) {
      for (const track of opened.getTracks()) track.stop();
      return;
    }

    try {
      meter = startMeter(opened, (reading) => {
        if (!disposed && token === generation) update({ reading });
      });
    } catch (error) {
      for (const track of opened.getTracks()) track.stop();
      update({ status: 'error', error: describeMicrophoneError(error) });
      return;
    }
    stream = opened;

    const [track] = opened.getAudioTracks();
    if (track) {
      const onEnded = () => {
        if (disposed || token !== generation) return;
        void enqueue(async () => {
          const previous = state.devices;
          await release();
          await reconcile(await readDevices(), previous);
        });
      };
      track.addEventListener('ended', onEnded);
      removeEndedListener = () => track.removeEventListener('ended', onEnded);
    }

    update({ status: 'live' });

    // Chromium reveals device names and IDs only after access is granted.
    const devices = await readDevices();
    if (deviceId !== null || disposed || token !== generation) return;
    const saved = loadSavedMicrophone(storage);
    const choice = chooseMicrophone(devices, saved);
    if (saved && choice.deviceId === saved && !choice.savedMissing) {
      await open(saved, null);
      return;
    }
    const current = chooseMicrophone(devices, null).deviceId;
    update({
      selectedId: current,
      notice: choice.savedMissing
        ? `Your saved microphone is not connected. Using ${labelFor(devices, current) ?? 'another microphone'}.`
        : null,
    });
  }

  /** Keep the selection valid after the device list changes. */
  async function reconcile(
    devices: MicrophoneOption[],
    previous: MicrophoneOption[],
  ): Promise<void> {
    if (devices.length === 0) {
      await release();
      generation += 1;
      update({
        status: 'no-device',
        selectedId: null,
        error: noMicrophone,
        notice: null,
        reading: silentReading,
      });
      return;
    }

    const saved = loadSavedMicrophone(storage);
    const choice = chooseMicrophone(devices, saved);
    const { added, removed } = compareMicrophones(previous, devices);
    const selected = state.selectedId;
    const selectedPresent =
      selected !== null &&
      devices.some((device) => device.deviceId === selected);
    const streamLive = stream !== null;

    if (choice.deviceId === null) {
      // Inputs exist but their IDs are hidden until access is granted.
      await open(null, null);
      return;
    }

    if (selectedPresent && streamLive && selected === choice.deviceId) {
      if (added.length > 0) {
        update({
          notice: `${added.map((option) => option.label).join(', ')} connected.`,
        });
      }
      return;
    }

    let notice: string | null = null;
    const removedSelected = removed.find(
      (option) => option.deviceId === selected,
    );
    if (removedSelected) {
      notice = `${removedSelected.label} was disconnected. Using ${labelFor(devices, choice.deviceId) ?? 'another microphone'}.`;
    } else if (choice.savedMissing) {
      notice = `Your saved microphone is not connected. Using ${labelFor(devices, choice.deviceId) ?? 'another microphone'}.`;
    } else if (selected !== null && selected !== choice.deviceId) {
      notice = `${labelFor(devices, choice.deviceId) ?? 'Your saved microphone'} is connected again.`;
    }

    await open(choice.deviceId, notice);
  }

  async function evaluateAccess(access: MicrophoneAccess): Promise<void> {
    update({ access });
    if (access.status === 'denied' || access.status === 'restricted') {
      await release();
      generation += 1;
      update({ status: 'blocked', error: blockedByOs, reading: silentReading });
      return;
    }
    if (access.status === 'not-determined' && access.canRequest) {
      update({ status: 'needs-access', error: null });
      return;
    }

    if (!mediaDevices) {
      update({
        status: 'error',
        error: {
          kind: 'unknown',
          message: 'This window cannot access microphones.',
        },
      });
      return;
    }

    if (!listening) {
      mediaDevices.addEventListener('devicechange', onDeviceChange);
      listening = true;
    }
    const previous = state.devices;
    await reconcile(await readDevices(), previous);
  }

  async function readAccess(): Promise<MicrophoneAccess> {
    if (!bridge) return unknownAccess;
    try {
      return await bridge.getMicrophoneAccess();
    } catch {
      return unknownAccess;
    }
  }

  function onDeviceChange(): void {
    void enqueue(async () => {
      const previous = state.devices;
      if (state.status === 'blocked' || state.status === 'needs-access') return;
      await reconcile(await readDevices(), previous);
    });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: () =>
      enqueue(async () => {
        update({ status: 'checking', error: null });
        await evaluateAccess(await readAccess());
      }),
    select: (deviceId) =>
      enqueue(async () => {
        if (!state.devices.some((device) => device.deviceId === deviceId)) {
          return;
        }
        saveMicrophone(storage, deviceId);
        if (deviceId === state.selectedId && stream) return;
        await open(deviceId, null);
      }),
    requestAccess: () =>
      enqueue(async () => {
        if (!bridge) return;
        let access: MicrophoneAccess;
        try {
          access = await bridge.requestMicrophoneAccess();
        } catch {
          access = await readAccess();
        }
        await evaluateAccess(access);
      }),
    async openSettings() {
      if (!bridge) return;
      try {
        await bridge.openMicrophoneSettings();
      } catch {
        // The blocked message already explains where to go.
      }
    },
    async dispose() {
      disposed = true;
      generation += 1;
      if (listening && mediaDevices) {
        mediaDevices.removeEventListener('devicechange', onDeviceChange);
        listening = false;
      }
      listeners.clear();
      await release();
    },
  };
}
