import { deferred } from './deferred';
import { open } from 'node:fs/promises';
import { createRecordingPolicyController } from '../../src/main/mute/policy-controller';
import { createScriptedDetector } from '../../src/main/mute/scripted-detector';
import { createRecorderService } from '../../src/main/recorder/recorder-service';
import { createRecordingStore } from '../../src/main/recorder/recording-store';
import { meetingId, participantId, userId } from './api';

export const crashIdentity = {
  apiOrigin: 'https://recovery.example',
  accountId: userId,
  meetingId,
  participantId,
};

export const crashSessionId = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

async function runFixture() {
  const root = process.argv[3];
  const status = process.argv[4];
  if (
    !root ||
    (status !== 'recording' && status !== 'paused' && status !== 'staged')
  ) {
    throw new Error('Missing crash fixture configuration.');
  }
  const ready = deferred<string>();
  const store = createRecordingStore({
    root,
    platform: process.platform,
    fileSystem:
      status === 'staged'
        ? {
            open,
            rename() {
              ready.resolve('staged');
              return new Promise<void>(() => undefined);
            },
          }
        : undefined,
  });
  // A detected mute pauses the session. There is no manual Pause (FR-040).
  const detector = createScriptedDetector({
    id: 'conference',
    kind: 'desktop-meeting-app',
  });
  const recorder = createRecorderService({
    createPolicy: () =>
      createRecordingPolicyController({
        detectors: [detector],
        mode: 'default',
      }),
    store,
    authorization: {
      refresh: async () => ({ ok: true, value: crashIdentity }),
      currentIdentity: () => crashIdentity,
    },
    newSessionId: () => crashSessionId,
    chunkDuration: { ok: true, value: 1_000 },
  });
  if (status !== 'staged') {
    recorder.onChunkSaved(() => {
      const snapshot = recorder.snapshot();
      if (snapshot.chunksSaved === (status === 'paused' ? 2 : 1)) {
        ready.resolve(snapshot.status);
      }
    });
  }
  const start = await recorder.start({ participantId, deviceId: 'default' });
  if (!start.ok) throw new Error('Could not start crash fixture.');
  recorder.append(crashSessionId, 1, new Int16Array(16_000).fill(1100));
  recorder.append(crashSessionId, 1, new Int16Array(801).fill(2300));
  if (status === 'paused') detector.report('muted');
  // The parent forcibly terminates this process. No stop or close callback runs.
  process.on('message', () => undefined);
  process.send?.(await ready.promise);
}

if (process.argv[2] === '--fixture') {
  void runFixture().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
