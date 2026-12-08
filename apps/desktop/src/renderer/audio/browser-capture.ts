import type { CaptureEnvironment } from './capture';
import workletUrl from './capture.worklet?worker&url';

/** The real browser services for recording capture. */
export function browserCaptureEnvironment(): CaptureEnvironment<
  AudioContext,
  AudioWorkletNode
> {
  return {
    getUserMedia: (constraints) =>
      navigator.mediaDevices.getUserMedia(constraints),
    createContext: () => new AudioContext({ latencyHint: 'interactive' }),
    createNode: (context, name, options) =>
      new AudioWorkletNode(context, name, options),
    workletUrl,
    setTimeout: (callback, ms) => window.setTimeout(callback, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
  };
}
