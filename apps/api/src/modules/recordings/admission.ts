import { Transform } from 'node:stream';
import type {
  FastifyReply,
  FastifyRequest,
  preParsingHookHandler,
} from 'fastify';
import { sendError } from '../projects/authorization.js';

interface Slot {
  handling: boolean;
  release(): void;
  abortBody?(): void;
}

class UploadBody extends Transform {
  receivedEncodedLength = 0;

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error: Error | null, chunk: Buffer) => void,
  ) {
    this.receivedEncodedLength += chunk.length;
    done(null, chunk);
  }
}

export function createUploadAdmission(limit: number, bodyTimeoutMs: number) {
  const slots = new WeakMap<FastifyRequest, Slot>();
  let active = 0;

  async function admit(request: FastifyRequest, reply: FastifyReply) {
    if (request.raw.destroyed || reply.raw.destroyed) return;
    if (active >= limit) {
      reply.header('retry-after', '1').header('connection', 'close');
      return sendError(
        reply,
        429,
        'audio_upload_busy',
        'Audio upload capacity is busy. Retry shortly.',
      );
    }
    active += 1;
    const slot: Slot = {
      handling: false,
      release() {
        if (!slots.delete(request)) return;
        active -= 1;
        reply.raw.off('close', disconnected);
      },
    };
    function disconnected() {
      // A handler may still be decoding or committing a complete upload after disconnect.
      if (slot.handling) return;
      slot.abortBody?.();
      slot.release();
    }
    slots.set(request, slot);
    reply.raw.once('close', disconnected);
  }

  const receive: preParsingHookHandler = (request, _reply, payload, done) => {
    const slot = slots.get(request);
    if (!slot) {
      done(new Error('Audio upload disconnected before admission.'));
      return;
    }

    const body = new UploadBody();
    const timer = setTimeout(() => {
      body.destroy(
        Object.assign(new Error('Audio upload body deadline exceeded.'), {
          statusCode: 408,
        }),
      );
    }, bodyTimeoutMs);
    const fail = (error: Error) => body.destroy(error);
    slot.abortBody = () => body.destroy();
    body.once('close', () => {
      clearTimeout(timer);
      payload.unpipe(body);
      delete slot.abortBody;
    });
    body.once('end', () => clearTimeout(timer));
    payload.once('error', fail);
    done(null, body);
    payload.pipe(body);
  };

  async function finished(request: FastifyRequest) {
    const slot = slots.get(request);
    slot?.abortBody?.();
    slot?.release();
  }

  async function handle<T>(request: FastifyRequest, work: () => Promise<T>) {
    const slot = slots.get(request);
    if (!slot) return;
    slot.handling = true;
    try {
      return await work();
    } finally {
      slot.handling = false;
      slot.release();
    }
  }

  return { admit, receive, finished, handle };
}
