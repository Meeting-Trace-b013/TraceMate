import { describe, expect, it, vi } from 'vitest';
import type { MicrophoneAccess } from '../src/bridge';
import {
  createMicrophonePicker,
  microphoneConstraints,
  type AccessBridge,
} from '../src/renderer/audio/microphone-picker';
import { microphonePreferenceKey } from '../src/renderer/audio/preference';
import { FakeMediaDevices, audioInput, fakeMeterFactory } from './fakes/media';

const defaultInput = audioInput('default', 'Default - Built-in Microphone');
const builtIn = audioInput('built-in', 'Built-in Microphone');
const usb = audioInput('usb', 'USB Microphone (046d:0825)');

const granted: MicrophoneAccess = {
  status: 'granted',
  canRequest: false,
  canOpenSettings: true,
};
const notDetermined: MicrophoneAccess = {
  status: 'not-determined',
  canRequest: true,
  canOpenSettings: true,
};
const denied: MicrophoneAccess = {
  status: 'denied',
  canRequest: false,
  canOpenSettings: true,
};

function memoryStorage(saved?: string) {
  const values = new Map<string, string>();
  if (saved) values.set(microphonePreferenceKey, saved);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    values,
  };
}

/** Each requestMicrophoneAccess call advances to the next status. */
function bridgeWith(...statuses: MicrophoneAccess[]) {
  let current = statuses[0]!;
  const rest = statuses.slice(1);
  return {
    getMicrophoneAccess: vi.fn(async () => current),
    requestMicrophoneAccess: vi.fn(async () => {
      current = rest.shift() ?? current;
      return current;
    }),
    openMicrophoneSettings: vi.fn(async () => true),
  } satisfies AccessBridge;
}

function setup({
  devices = [defaultInput, builtIn, usb],
  saved,
  bridge = bridgeWith(granted),
}: {
  devices?: ReturnType<typeof audioInput>[];
  saved?: string;
  bridge?: AccessBridge | null;
} = {}) {
  const media = new FakeMediaDevices(devices);
  const storage = memoryStorage(saved);
  const meters = fakeMeterFactory();
  const picker = createMicrophonePicker({
    mediaDevices: media,
    storage,
    bridge,
    startMeter: meters.startMeter,
  });
  return { picker, media, storage, meters };
}

const openIds = (media: FakeMediaDevices) =>
  media.openTracks().map((track) => track.deviceId);

describe('microphone picker', () => {
  it('opens the system default when nothing is saved', async () => {
    const { picker, media, meters } = setup();
    await picker.start();

    const state = picker.getState();
    expect(state.status).toBe('live');
    expect(state.selectedId).toBe('default');
    expect(state.devices.map((device) => device.label)).toEqual([
      'System default (Built-in Microphone)',
      'Built-in Microphone',
      'USB Microphone',
    ]);
    expect(media.requests).toEqual([microphoneConstraints('default')]);
    expect(meters.startMeter).toHaveBeenCalledOnce();
  });

  it('requests audio only, with raw input for metering', () => {
    expect(microphoneConstraints('usb')).toEqual({
      audio: {
        deviceId: { exact: 'usb' },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      video: false,
    });
  });

  it('reopens the saved device', async () => {
    const { picker, media } = setup({ saved: 'usb' });
    await picker.start();
    expect(picker.getState()).toMatchObject({
      status: 'live',
      selectedId: 'usb',
      notice: null,
    });
    expect(openIds(media)).toEqual(['usb']);
  });

  it('falls back to the default when the saved device is missing', async () => {
    const { picker, storage } = setup({ saved: 'unplugged' });
    await picker.start();
    expect(picker.getState()).toMatchObject({
      status: 'live',
      selectedId: 'default',
      notice:
        'Your saved microphone is not connected. Using System default (Built-in Microphone).',
    });
    expect(storage.values.get(microphonePreferenceKey)).toBe('unplugged');
  });

  it('remembers a new choice and releases the previous stream', async () => {
    const { picker, media, meters, storage } = setup();
    await picker.start();
    await picker.select('usb');

    expect(storage.values.get(microphonePreferenceKey)).toBe('usb');
    expect(picker.getState().selectedId).toBe('usb');
    expect(media.tracks[0]!.stopped).toBe(true);
    expect(meters.meters[0]!.stopped).toBe(true);
    expect(openIds(media)).toEqual(['usb']);
  });

  it('ignores a selection that is not in the list', async () => {
    const { picker, storage } = setup();
    await picker.start();
    await picker.select('ghost');
    expect(storage.values.has(microphonePreferenceKey)).toBe(false);
    expect(picker.getState().selectedId).toBe('default');
  });

  it('adds a plugged-in device to the list without switching', async () => {
    const { picker, media } = setup({ devices: [defaultInput, builtIn] });
    await picker.start();
    media.change([defaultInput, builtIn, usb]);

    await vi.waitFor(() =>
      expect(picker.getState().notice).toBe('USB Microphone connected.'),
    );
    expect(picker.getState().devices.map((d) => d.deviceId)).toEqual([
      'default',
      'built-in',
      'usb',
    ]);
    expect(picker.getState().selectedId).toBe('default');
    expect(media.tracks).toHaveLength(1);
  });

  it('falls back when the selected device is removed', async () => {
    const { picker, media } = setup({ saved: 'usb' });
    await picker.start();
    media.change([defaultInput, builtIn]);

    await vi.waitFor(() =>
      expect(picker.getState().selectedId).toBe('default'),
    );
    expect(picker.getState()).toMatchObject({
      status: 'live',
      notice:
        'USB Microphone was disconnected. Using System default (Built-in Microphone).',
    });
    expect(picker.getState().devices).toHaveLength(2);
    expect(media.tracks[0]!.stopped).toBe(true);
    expect(openIds(media)).toEqual(['default']);
  });

  it('returns to the saved device when it is plugged back in', async () => {
    const { picker, media } = setup({
      devices: [defaultInput, builtIn],
      saved: 'usb',
    });
    await picker.start();
    expect(picker.getState().selectedId).toBe('default');

    media.change([defaultInput, builtIn, usb]);
    await vi.waitFor(() => expect(picker.getState().selectedId).toBe('usb'));
    expect(picker.getState().notice).toBe('USB Microphone is connected again.');
    expect(openIds(media)).toEqual(['usb']);
  });

  it('shows an empty state when no microphone exists, then recovers', async () => {
    const { picker, media } = setup({ devices: [] });
    await picker.start();
    expect(picker.getState()).toMatchObject({
      status: 'no-device',
      selectedId: null,
      error: { kind: 'missing' },
    });
    expect(media.requests).toHaveLength(0);

    media.change([builtIn]);
    await vi.waitFor(() => expect(picker.getState().status).toBe('live'));
    expect(picker.getState().selectedId).toBe('built-in');
  });

  it('releases the stream when the last microphone is removed', async () => {
    const { picker, media, meters } = setup({ devices: [builtIn] });
    await picker.start();
    media.change([]);
    await vi.waitFor(() => expect(picker.getState().status).toBe('no-device'));
    expect(media.openTracks()).toHaveLength(0);
    expect(meters.meters[0]!.stopped).toBe(true);
    expect(picker.getState().reading.level).toBe(0);
  });

  it('reveals names after access when IDs start hidden, then opens the saved device', async () => {
    const { picker, media } = setup({ saved: 'usb' });
    media.hideUntilGranted = true;
    await picker.start();

    expect(media.requests[0]).toEqual(microphoneConstraints(null));
    expect(picker.getState()).toMatchObject({
      status: 'live',
      selectedId: 'usb',
    });
    expect(picker.getState().devices.map((d) => d.deviceId)).toEqual([
      'default',
      'built-in',
      'usb',
    ]);
    expect(openIds(media)).toEqual(['usb']);
  });

  it('selects the default after hidden IDs when nothing is saved', async () => {
    const { picker, media } = setup();
    media.hideUntilGranted = true;
    await picker.start();
    expect(picker.getState()).toMatchObject({
      status: 'live',
      selectedId: 'default',
      notice: null,
    });
    expect(media.requests).toHaveLength(1);
  });

  it('switches to a fallback when the live track ends', async () => {
    const { picker, media } = setup({ saved: 'usb' });
    await picker.start();
    media.devices = [defaultInput, builtIn];
    media.tracks[0]!.end();
    await vi.waitFor(() =>
      expect(picker.getState().selectedId).toBe('default'),
    );
    expect(picker.getState().notice).toBe(
      'USB Microphone was disconnected. Using System default (Built-in Microphone).',
    );
  });

  it.each([
    ['NotAllowedError', 'blocked', 'blocked'],
    ['NotReadableError', 'error', 'busy'],
    ['NotFoundError', 'error', 'missing'],
    ['TypeError', 'error', 'unknown'],
  ] as const)(
    'maps a %s from getUserMedia to %s / %s',
    async (name, status, kind) => {
      const { picker, media } = setup();
      media.failure = new DOMException('Secret Device Name', name);
      await picker.start();
      expect(picker.getState()).toMatchObject({ status, error: { kind } });
      expect(picker.getState().error!.message).not.toContain('Secret');
    },
  );

  it('releases the stream and stops listening on dispose', async () => {
    const { picker, media, meters } = setup();
    await picker.start();
    expect(media.listenerCount).toBe(1);
    await picker.dispose();

    expect(media.listenerCount).toBe(0);
    expect(media.openTracks()).toHaveLength(0);
    expect(meters.meters[0]!.stop).toHaveBeenCalledOnce();
  });

  it('stops a stream that finishes opening after dispose', async () => {
    const { picker, media, meters } = setup();
    let release: (() => void) | undefined;
    const original = media.getUserMedia.bind(media);
    vi.spyOn(media, 'getUserMedia').mockImplementation(async (constraints) => {
      await new Promise<void>((resolve) => (release = resolve));
      return original(constraints);
    });

    const starting = picker.start();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await picker.dispose();
    release!();
    await starting;

    expect(media.tracks).toHaveLength(1);
    expect(media.openTracks()).toHaveLength(0);
    expect(meters.startMeter).not.toHaveBeenCalled();
  });

  describe('OS access', () => {
    it('asks before touching the microphone on macOS', async () => {
      const bridge = bridgeWith(notDetermined, granted);
      const { picker, media } = setup({ bridge });
      await picker.start();
      expect(picker.getState().status).toBe('needs-access');
      expect(media.requests).toHaveLength(0);

      await picker.requestAccess();
      expect(bridge.requestMicrophoneAccess).toHaveBeenCalledOnce();
      expect(picker.getState().status).toBe('live');
    });

    it('shows a blocked state with a settings path when the OS refuses', async () => {
      const bridge = bridgeWith(notDetermined, denied);
      const { picker, media } = setup({ bridge });
      await picker.start();
      await picker.requestAccess();

      expect(picker.getState()).toMatchObject({
        status: 'blocked',
        access: { canOpenSettings: true },
        error: { kind: 'blocked' },
      });
      expect(media.requests).toHaveLength(0);
      await picker.openSettings();
      expect(bridge.openMicrophoneSettings).toHaveBeenCalledOnce();
    });

    it('treats a Windows privacy block as blocked', async () => {
      const { picker, media } = setup({ bridge: bridgeWith(denied) });
      await picker.start();
      expect(picker.getState().status).toBe('blocked');
      expect(media.requests).toHaveLength(0);
    });

    it('releases a live stream when a recheck finds access revoked', async () => {
      let access = granted;
      const bridge: AccessBridge = {
        getMicrophoneAccess: async () => access,
        requestMicrophoneAccess: async () => access,
        openMicrophoneSettings: async () => true,
      };
      const { picker, media } = setup({ bridge });
      await picker.start();
      access = denied;
      await picker.start();
      expect(picker.getState().status).toBe('blocked');
      expect(media.openTracks()).toHaveLength(0);
    });

    it('works without the desktop bridge when no OS setting exists', async () => {
      const { picker } = setup({ bridge: null });
      await picker.start();
      expect(picker.getState()).toMatchObject({
        status: 'live',
        access: { status: 'unknown', canOpenSettings: false },
      });
    });

    it('treats a failed bridge read as unknown rather than blocked', async () => {
      const bridge: AccessBridge = {
        getMicrophoneAccess: async () => {
          throw new Error('IPC refused');
        },
        requestMicrophoneAccess: async () => granted,
        openMicrophoneSettings: async () => false,
      };
      const { picker } = setup({ bridge });
      await picker.start();
      expect(picker.getState().status).toBe('live');
    });
  });
});
