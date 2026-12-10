import { execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import type { JsonValue } from '@tracemate/contracts';
import {
  StageError,
  type StageHandler,
  type WorkerInput,
} from './coordinator.js';

function workerEnvironment() {
  const runtime = new Set([
    'PATH',
    'HOME',
    'USERPROFILE',
    'SYSTEMROOT',
    'TMPDIR',
    'TEMP',
    'LANG',
    'SSL_CERT_FILE',
  ]);
  // Give the worker its provider configuration and runtime paths. API signing,
  // Redis and PostgreSQL credentials stay with the coordinator.
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        runtime.has(key.toUpperCase()) ||
        key.startsWith('TM_') ||
        key.startsWith('GROQ_'),
    ),
  );
}

export function speechHandler(python: string): StageHandler {
  return async ({ inputs, speechSettings, checkpoints, report, signal }) => {
    const tracks = new Map<string, WorkerInput[]>();
    for (const input of inputs) {
      const chunks = tracks.get(input.session.id);
      if (chunks) chunks.push(input);
      else tracks.set(input.session.id, [input]);
    }

    const completed = new Set(
      checkpoints
        .filter(({ stage }) => stage === 'transcribing')
        .map(({ key }) => key),
    );
    let done = completed.size;
    for (const [sessionId, chunks] of tracks) {
      if (completed.has(sessionId)) continue;
      const endOffsetMs = chunks.reduce(
        (end, { chunk }) =>
          Math.max(end, chunk.startOffsetMs + chunk.durationMs),
        0,
      );
      const header = { ...speechSettings, endOffsetMs };
      async function* request() {
        yield JSON.stringify(header) + '\n';
        for (const { chunk, readAudio } of chunks) {
          signal.throwIfAborted();
          yield (
            JSON.stringify({
              offsetMs: chunk.startOffsetMs,
              flac: (await readAudio()).toString('base64'),
            }) + '\n'
          );
        }
      }

      // The Python bridge accepts one participant session and uses SpeechStage.
      // Output remains a private checkpoint until later integration publishes it.
      const segments = await new Promise<JsonValue[]>((resolve, reject) => {
        const child = execFile(
          python,
          ['-I', '-m', 'tracemate_speech.processing'],
          {
            env: workerEnvironment(),
            signal,
            killSignal: 'SIGKILL',
            maxBuffer: 32 * 1024 * 1024,
          },
          (error, stdout) => {
            if (error) {
              reject(new StageError('worker_failed', true));
              return;
            }
            try {
              const output: unknown = JSON.parse(stdout);
              if (!Array.isArray(output))
                throw new TypeError('Invalid speech output.');
              resolve(output as JsonValue[]);
            } catch {
              reject(new StageError('worker_failed', false));
            }
          },
        );
        void pipeline(request(), child.stdin!, { signal }).catch(
          (error: unknown) => {
            child.kill('SIGKILL');
            reject(error);
          },
        );
      });
      done++;
      await report(done / tracks.size, { key: sessionId, payload: segments });
    }
  };
}
