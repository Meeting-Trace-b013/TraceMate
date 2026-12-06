import { describe, expect, it } from 'vitest';
import {
  chooseMicrophone,
  compareMicrophones,
  listMicrophones,
  type DeviceInfoLike,
} from '../src/renderer/audio/devices';
import {
  loadSavedMicrophone,
  microphonePreferenceKey,
  saveMicrophone,
} from '../src/renderer/audio/preference';

const input = (deviceId: string, label: string): DeviceInfoLike => ({
  deviceId,
  label,
  kind: 'audioinput',
});

const windowsDevices: DeviceInfoLike[] = [
  input('communications', 'Communications - Headset Microphone (Jabra)'),
  { deviceId: 'speaker', label: 'Speakers', kind: 'audiooutput' },
  input('usb-1', 'USB Audio Device (046d:0825)'),
  input('default', 'Default - Microphone Array (Realtek(R) Audio)'),
  input('array-1', 'Microphone Array (Realtek(R) Audio)'),
  { deviceId: 'cam', label: 'Webcam', kind: 'videoinput' },
];

describe('listMicrophones', () => {
  it('lists audio inputs with readable names and the default first', () => {
    expect(listMicrophones(windowsDevices)).toEqual([
      {
        deviceId: 'default',
        label: 'System default (Microphone Array (Realtek(R) Audio))',
        isSystemDefault: true,
      },
      { deviceId: 'usb-1', label: 'USB Audio Device', isSystemDefault: false },
      {
        deviceId: 'array-1',
        label: 'Microphone Array (Realtek(R) Audio)',
        isSystemDefault: false,
      },
    ]);
  });

  it('names unlabelled inputs and collapses duplicate IDs', () => {
    expect(
      listMicrophones([input('', ''), input('', ''), input('a', '  ')]),
    ).toEqual([
      { deviceId: '', label: 'Microphone 1', isSystemDefault: false },
      { deviceId: 'a', label: 'Microphone 2', isSystemDefault: false },
    ]);
    expect(listMicrophones([input('default', '')])[0]?.label).toBe(
      'System default',
    );
  });

  it('returns an empty list when no microphone exists', () => {
    expect(
      listMicrophones([{ deviceId: 'o', label: 'Out', kind: 'audiooutput' }]),
    ).toEqual([]);
  });
});

describe('chooseMicrophone', () => {
  const options = listMicrophones(windowsDevices);

  it('keeps a saved device that is present', () => {
    expect(chooseMicrophone(options, 'usb-1')).toEqual({
      deviceId: 'usb-1',
      savedMissing: false,
    });
  });

  it('falls back to the system default when the saved device is gone', () => {
    expect(chooseMicrophone(options, 'unplugged')).toEqual({
      deviceId: 'default',
      savedMissing: true,
    });
  });

  it('uses the first input when there is no default alias', () => {
    const withoutDefault = options.filter((option) => !option.isSystemDefault);
    expect(chooseMicrophone(withoutDefault, null)).toEqual({
      deviceId: 'usb-1',
      savedMissing: false,
    });
  });

  it('returns no device for an empty list or hidden device IDs', () => {
    expect(chooseMicrophone([], 'usb-1')).toEqual({
      deviceId: null,
      savedMissing: true,
    });
    expect(chooseMicrophone(listMicrophones([input('', '')]), null)).toEqual({
      deviceId: null,
      savedMissing: false,
    });
  });
});

describe('compareMicrophones', () => {
  it('reports added and removed devices', () => {
    const before = listMicrophones([input('default', ''), input('a', 'A')]);
    const after = listMicrophones([input('default', ''), input('b', 'B')]);
    const changes = compareMicrophones(before, after);
    expect(changes.added.map((option) => option.deviceId)).toEqual(['b']);
    expect(changes.removed.map((option) => option.deviceId)).toEqual(['a']);
    expect(compareMicrophones(after, after)).toEqual({
      added: [],
      removed: [],
    });
  });
});

describe('microphone preference', () => {
  function memoryStorage() {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      values,
    };
  }

  it('remembers the last choice', () => {
    const storage = memoryStorage();
    expect(loadSavedMicrophone(storage)).toBeNull();
    saveMicrophone(storage, 'usb-1');
    expect(storage.values.get(microphonePreferenceKey)).toBe('usb-1');
    expect(loadSavedMicrophone(storage)).toBe('usb-1');
  });

  it('treats unavailable storage as no saved choice', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(loadSavedMicrophone(broken)).toBeNull();
    expect(() => saveMicrophone(broken, 'x')).not.toThrow();
  });
});
