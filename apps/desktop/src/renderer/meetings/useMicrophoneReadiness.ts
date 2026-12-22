import { microphoneReportIntervalMs } from '@tracemate/contracts';
import { useEffect } from 'react';

/** The parts of `navigator.mediaDevices` this hook reads. */
export interface DeviceListLike {
  enumerateDevices(): Promise<{ kind: string }[]>;
  addEventListener(type: 'devicechange', listener: () => void): void;
  removeEventListener(type: 'devicechange', listener: () => void): void;
}

/**
 * Reports this computer's microphone readiness for the meeting panel
 * (FR-039) while the person has joined a live meeting and its room is open:
 * at once, every `microphoneReportIntervalMs`, and when a device is plugged
 * in or out. Listing devices never opens the microphone, and only whether an
 * input exists leaves this hook. A failed report is not shown: the panel
 * reads a missing report as unknown.
 */
export function useMicrophoneReadiness(
  meetingId: string | null,
  devices: DeviceListLike | undefined = navigator.mediaDevices,
): void {
  useEffect(() => {
    const bridge = window.traceMate;
    if (!meetingId || !bridge || !devices) return undefined;
    let current = true;
    let inFlight = false;
    async function report() {
      if (!current || inFlight || !bridge || !devices || !meetingId) return;
      inFlight = true;
      try {
        const available = (await devices.enumerateDevices()).some(
          (device) => device.kind === 'audioinput',
        );
        if (current)
          await bridge.reportMicrophoneReadiness(meetingId, available);
      } catch {
        // The next report tries again.
      } finally {
        inFlight = false;
      }
    }
    const onChange = () => void report();
    void report();
    const timer = setInterval(onChange, microphoneReportIntervalMs);
    devices.addEventListener('devicechange', onChange);
    return () => {
      current = false;
      clearInterval(timer);
      devices.removeEventListener('devicechange', onChange);
    };
  }, [meetingId, devices]);
}
