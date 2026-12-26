/**
 * Capture AudioWorklet (Task 2.9). Runs on the audio rendering thread: it
 * downmixes each render quantum, resamples it to 16 kHz, converts it to
 * 16-bit and posts 100 ms batches to the page. It produces no output, so the
 * microphone is never played back.
 */
import {
  CaptureProcessorCore,
  captureProcessorName,
  isCaptureProcessorOptions,
  type CaptureCommand,
  type CaptureMessage,
} from './capture-processor';

// AudioWorkletGlobalScope members, which the DOM library does not declare.
declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new (options: {
    processorOptions?: unknown;
  }) => AudioWorkletProcessor,
): void;

class CaptureProcessor extends AudioWorkletProcessor {
  private readonly core: CaptureProcessorCore;

  constructor(options: { processorOptions?: unknown }) {
    super();
    const settings = options.processorOptions;
    if (
      !isCaptureProcessorOptions(settings) ||
      settings.inputRate !== sampleRate
    ) {
      throw new Error('The capture worklet needs the context sample rate.');
    }
    this.core = new CaptureProcessorCore(
      settings,
      (message: CaptureMessage) => {
        if (message.type === 'samples') {
          this.port.postMessage(message, [message.samples.buffer]);
        } else {
          this.port.postMessage(message);
        }
      },
    );
    this.port.onmessage = (event: MessageEvent<CaptureCommand>) => {
      if (event.data?.type === 'flush') this.core.flush();
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0] ?? [];
    return this.core.process(input, input[0]?.length ?? 128, currentTime);
  }
}

registerProcessor(captureProcessorName, CaptureProcessor);
