/** The MediaDeviceInfo fields the picker reads. */
export interface DeviceInfoLike {
  deviceId: string;
  kind: string;
  label: string;
  groupId?: string;
}

export interface MicrophoneOption {
  deviceId: string;
  label: string;
  /** Chromium's alias that follows the OS default input. */
  isSystemDefault: boolean;
}

export const systemDefaultId = 'default';
/** Chromium's Windows alias for the communications device. */
const communicationsId = 'communications';

/** Drop USB vendor:product suffixes such as "(046d:0825)". */
function tidyLabel(label: string): string {
  return label
    .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function describeDefault(label: string): string {
  const named = tidyLabel(label.replace(/^default\s*-\s*/i, ''));
  return named ? `System default (${named})` : 'System default';
}

/**
 * Turn enumerated devices into readable microphone choices. The system
 * default alias comes first. Before permission, Chromium hides labels and
 * device IDs, so unnamed inputs get numbered names.
 */
export function listMicrophones(
  devices: readonly DeviceInfoLike[],
): MicrophoneOption[] {
  const seen = new Set<string>();
  const options: MicrophoneOption[] = [];
  let unnamed = 0;

  for (const device of devices) {
    if (device.kind !== 'audioinput') continue;
    if (device.deviceId === communicationsId) continue;
    if (seen.has(device.deviceId)) continue;
    seen.add(device.deviceId);

    const isSystemDefault = device.deviceId === systemDefaultId;
    let label = isSystemDefault
      ? describeDefault(device.label)
      : tidyLabel(device.label);
    if (!label) {
      unnamed += 1;
      label = `Microphone ${unnamed}`;
    }
    options.push({ deviceId: device.deviceId, label, isSystemDefault });
  }

  return options.sort(
    (left, right) =>
      Number(right.isSystemDefault) - Number(left.isSystemDefault),
  );
}

export interface MicrophoneChoice {
  deviceId: string | null;
  /** A saved choice existed but that device is no longer present. */
  savedMissing: boolean;
}

/**
 * Prefer the saved device, then the system default alias, then the first
 * input. Returns null when no microphone exists.
 */
export function chooseMicrophone(
  options: readonly MicrophoneOption[],
  savedId: string | null,
): MicrophoneChoice {
  const usable = options.filter((option) => option.deviceId !== '');
  if (savedId && usable.some((option) => option.deviceId === savedId)) {
    return { deviceId: savedId, savedMissing: false };
  }

  const fallback =
    usable.find((option) => option.isSystemDefault) ?? usable[0] ?? null;
  return {
    deviceId: fallback?.deviceId ?? null,
    savedMissing: savedId !== null && savedId !== '',
  };
}

export interface MicrophoneChanges {
  added: MicrophoneOption[];
  removed: MicrophoneOption[];
}

export function compareMicrophones(
  previous: readonly MicrophoneOption[],
  next: readonly MicrophoneOption[],
): MicrophoneChanges {
  const before = new Set(previous.map((option) => option.deviceId));
  const after = new Set(next.map((option) => option.deviceId));
  return {
    added: next.filter((option) => !before.has(option.deviceId)),
    removed: previous.filter((option) => !after.has(option.deviceId)),
  };
}
