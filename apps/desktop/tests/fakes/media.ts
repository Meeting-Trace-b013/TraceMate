import { vi } from 'vitest';
import type { DeviceInfoLike } from '../../src/renderer/audio/devices';
import type {
  AnalyserLike,
  AudioContextLike,
  LevelMeter,
  MeterEnvironment,
} from '../../src/renderer/audio/level-meter';
import type { MediaDevicesLike } from '../../src/renderer/audio/microphone-picker';

export class FakeTrack {
  stopped = false;
  private listeners = new Set<() => void>();

  constructor(readonly deviceId: string | null) {}

  stop(): void {
    this.stopped = true;
  }

  addEventListener(_type: 'ended', listener: () => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'ended', listener: () => void): void {
    this.listeners.delete(listener);
  }

  /** Simulate the browser ending the track, as on unplug. */
  end(): void {
    this.stopped = true;
    for (const listener of this.listeners) listener();
  }
}

export function fakeStream(track: FakeTrack): MediaStream {
  return {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
}

export function audioInput(deviceId: string, label: string): DeviceInfoLike {
  return { deviceId, label, kind: 'audioinput' };
}

/** A navigator.mediaDevices stand-in with scriptable devices and errors. */
export class FakeMediaDevices implements MediaDevicesLike {
  devices: DeviceInfoLike[];
  /** Before access, Chromium hides device IDs and labels. */
  hideUntilGranted = false;
  granted = false;
  failure: Error | null = null;
  readonly tracks: FakeTrack[] = [];
  readonly requests: MediaStreamConstraints[] = [];
  private listeners = new Set<() => void>();

  constructor(devices: DeviceInfoLike[]) {
    this.devices = devices;
  }

  async enumerateDevices(): Promise<DeviceInfoLike[]> {
    if (this.hideUntilGranted && !this.granted) {
      return this.devices.map((device) => ({
        ...device,
        deviceId: '',
        label: '',
      }));
    }
    return this.devices.map((device) => ({ ...device }));
  }

  async getUserMedia(
    constraints: MediaStreamConstraints,
  ): Promise<MediaStream> {
    this.requests.push(constraints);
    if (this.failure) throw this.failure;
    const audio = constraints.audio;
    const requested =
      typeof audio === 'object' && audio.deviceId
        ? (audio.deviceId as { exact: string }).exact
        : null;
    if (
      requested !== null &&
      !this.devices.some((device) => device.deviceId === requested)
    ) {
      throw new DOMException('Requested device not found', 'NotFoundError');
    }
    this.granted = true;
    const track = new FakeTrack(requested);
    this.tracks.push(track);
    return fakeStream(track);
  }

  addEventListener(_type: 'devicechange', listener: () => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'devicechange', listener: () => void): void {
    this.listeners.delete(listener);
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  /** Replace the device list and fire devicechange. */
  change(devices: DeviceInfoLike[]): void {
    this.devices = devices;
    for (const listener of this.listeners) listener();
  }

  openTracks(): FakeTrack[] {
    return this.tracks.filter((track) => !track.stopped);
  }
}

export function fakeMeterFactory() {
  const meters: { stop: ReturnType<typeof vi.fn>; stopped: boolean }[] = [];
  const startMeter = vi.fn((): LevelMeter => {
    const meter = {
      stopped: false,
      stop: vi.fn(async () => {
        meter.stopped = true;
      }),
    };
    meters.push(meter);
    return meter;
  });
  return { startMeter, meters };
}

/** Web Audio fake whose analyser returns the next scripted frame. */
export class FakeAudioContext implements AudioContextLike {
  state = 'running';
  frames: Float32Array[] = [];
  readonly source = {
    connect: vi.fn<(destination: AnalyserLike) => void>(),
    disconnect: vi.fn<() => void>(),
  };
  readonly analyser = {
    fftSize: 0,
    getFloatTimeDomainData: (array: Float32Array<ArrayBuffer>) => {
      const frame = this.frames.shift() ?? new Float32Array(array.length);
      array.set(frame.subarray(0, array.length));
    },
    disconnect: vi.fn<() => void>(),
  } satisfies AnalyserLike;
  readonly close = vi.fn(async () => {
    this.state = 'closed';
  });

  createMediaStreamSource() {
    return this.source;
  }

  createAnalyser() {
    return this.analyser;
  }
}

/** Manual animation frames and a manual monotonic clock. */
export function fakeMeterEnvironment(context: FakeAudioContext) {
  let now = 0;
  let nextHandle = 1;
  const pending = new Map<number, () => void>();
  const environment: MeterEnvironment = {
    createAudioContext: () => context,
    now: () => now,
    requestFrame: (callback) => {
      const handle = nextHandle++;
      pending.set(handle, callback);
      return handle;
    },
    cancelFrame: (handle) => void pending.delete(handle),
  };
  return {
    environment,
    pendingFrames: () => pending.size,
    /** Advance the clock and run the frames queued so far. */
    frame(elapsedMs = 16) {
      now += elapsedMs;
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback();
    },
  };
}
