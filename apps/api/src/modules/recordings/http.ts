import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { meetings, participants, recordingSessions } from '../../db/schema.js';
import { sendMissing } from '../meetings/purge.js';
import { participantMissing } from '../meetings/store.js';
import {
  authorizeProject,
  isUuid,
  sendError,
  wasRemovedMember,
} from '../projects/authorization.js';
import { requireKey, sendIdempotent, sendOutcome } from '../projects/http.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import { createUploadAdmission } from './admission.js';
import { drainAudioPurge } from './audio-purge.js';
import { createFlacValidator } from './flac.js';
import {
  maxChunkBytes,
  readChunk,
  readRecordingFinalize,
  readRecordingSession,
} from './inputs.js';
import {
  initializeAudioStorage,
  sha256,
  type AudioStorage,
} from './storage.js';
import {
  confirmNoAudio,
  openRecordingSession,
  readRecordingEvidence,
  recordingMissing,
  recordingStatus,
  sealRecordingSession,
  storeChunk,
} from './store.js';

function unavailable(reply: FastifyReply) {
  return sendError(
    reply,
    503,
    'audio_storage_unavailable',
    'Audio storage is unavailable.',
  );
}

function invalid(reply: FastifyReply) {
  return sendError(
    reply,
    400,
    'invalid_input',
    'The recording request is invalid.',
  );
}

function mime(type: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (
      request.headers['content-type']
        ?.split(';', 1)[0]
        ?.trim()
        .toLowerCase() !== type
    )
      return sendError(
        reply,
        415,
        'unsupported_media_type',
        `Use a ${type} request body.`,
      );
  };
}

export function registerRecordings(
  app: FastifyInstance,
  database: ApiDatabase | null,
  root: string | undefined,
  uploadSlots: number,
  bodyTimeoutMs: number,
  events: EventPublisher = noEvents,
  { audioPurgeIntervalMs = 30_000 } = {} as {
    audioPurgeIntervalMs?: number | undefined;
  },
) {
  let storage: AudioStorage | undefined;
  // Deleted meetings leave audio files to remove (ADR 043). One pass runs at a
  // time; the timer starts once this process owns the volume.
  let purging: Promise<unknown> | undefined;
  const purgeAudio = () => {
    if (!database || !storage) return Promise.resolve();
    purging ??= drainAudioPurge(database, storage, app.log)
      .catch(() => app.log.warn('The audio purge failed.'))
      .finally(() => {
        purging = undefined;
      });
    return purging;
  };
  const validateFlac = createFlacValidator();
  const admission = createUploadAdmission(uploadSlots, bodyTimeoutMs);
  if (root) {
    app.addHook('onReady', async () => {
      if (!database) throw new Error('Audio storage requires PostgreSQL.');
      storage = await initializeAudioStorage(database, root);
      if (audioPurgeIntervalMs > 0) {
        const timer = setInterval(
          () => void purgeAudio(),
          audioPurgeIntervalMs,
        );
        timer.unref();
        app.addHook('onClose', async () => clearInterval(timer));
        void purgeAudio();
      }
    });
  }

  void app.register((routes, _options, done) => {
    routes.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer' },
      (_request, body, next) => next(null, body),
    );
    routes.addHook('onRequest', async (_request, reply) => {
      reply.header('cache-control', 'no-store');
    });
    routes.setErrorHandler(
      (error: Error & { statusCode?: number }, request, reply) => {
        if (error.statusCode === 400) return invalid(reply);
        if (error.statusCode === 408) {
          reply.header('connection', 'close');
          return sendError(
            reply,
            408,
            'audio_body_timeout',
            'The audio upload body was not received in time.',
          );
        }
        if (error.statusCode === 413) {
          reply.header('connection', 'close');
          return sendError(
            reply,
            413,
            'body_too_large',
            'Audio request exceeds the size limit.',
          );
        }
        if (error.statusCode === 415)
          return sendError(
            reply,
            415,
            'unsupported_media_type',
            'This content type is unsupported.',
          );
        request.log.error('Recording request failed.');
        return unavailable(reply);
      },
    );

    routes.decorateRequest('recordingOwner', null);
    // A recorder that opens or seals a session, or says it has none, changes
    // what the Host sees (ADR 038). Chunk uploads are not announced: there are
    // too many of them.
    routes.addHook('onResponse', async (request, reply) => {
      const owner = request.recordingOwner;
      if (!owner || reply.statusCode >= 300) return;
      const route = request.routeOptions.url;
      if (
        (request.method === 'POST' &&
          route === '/api/v1/participants/:participantId/recording-sessions') ||
        (request.method === 'PUT' &&
          (route === '/api/v1/recording-sessions/:sessionId/finalization' ||
            route === '/api/v1/participants/:participantId/no-audio'))
      ) {
        events.participant(owner.participantId, 'attendance');
      }
    });
    function authorizeResource(
      resource: 'participantId' | 'sessionId',
      requireStorage = true,
    ) {
      return async (request: FastifyRequest, reply: FastifyReply) => {
        if (!database || !request.identity) return unavailable(reply);
        const id = (request.params as Record<string, unknown>)[resource];
        if (!isUuid(id)) return invalid(reply);
        const userId = request.identity.user.id;
        const missing =
          resource === 'participantId' ? participantMissing : recordingMissing;
        const ownerColumns = {
          participantId: participants.id,
          projectId: participants.projectId,
        };
        const owner = eq(participants.userId, userId);
        const [row] =
          resource === 'participantId'
            ? await database
                .select(ownerColumns)
                .from(participants)
                .where(and(eq(participants.id, id), owner))
            : await database
                .select(ownerColumns)
                .from(recordingSessions)
                .innerJoin(
                  participants,
                  eq(participants.id, recordingSessions.participantId),
                )
                .where(and(eq(recordingSessions.id, id), owner));
        // A recording of a deleted meeting answers 410, so its desktop
        // discards the local copy instead of retrying (ADR 043).
        if (!row) return sendMissing(database, reply, id, userId, missing);
        // The Leader can remove someone only once none of their meetings is
        // live (ADR 040), so a removed member still finishes uploading what
        // they recorded before (FIX-10): the sessions and chunks of their own
        // attendance, judged below by its consent and recording windows, all of
        // which closed before the removal. They can open nothing else.
        let removed: boolean;
        try {
          removed = await wasRemovedMember(database, row.projectId, userId);
        } catch {
          request.log.error('Could not verify project membership.');
          return unavailable(reply);
        }
        if (!removed) {
          await authorizeProject(
            database,
            request,
            reply,
            row.projectId,
            'recordings.writeOwn',
            missing,
          );
          if (reply.sent) return;
        }
        // Consent is judged in the store, by the consent windows of the
        // attendance: a session and each chunk must fall inside one, so audio
        // captured before a withdrawal still arrives after it (ADR 037).
        // Sealing a manifest writes no file, so it does not need the volume.
        if (requireStorage && !storage) return unavailable(reply);
        request.recordingOwner = {
          participantId: row.participantId,
          projectId: row.projectId,
          userId,
        };
      };
    }

    routes.post(
      '/api/v1/participants/:participantId/recording-sessions',
      {
        bodyLimit: 4_096,
        onRequest: [
          app.authenticate,
          authorizeResource('participantId'),
          mime('application/json'),
        ],
      },
      async (request, reply) => {
        if (!database || !storage || !request.recordingOwner)
          return unavailable(reply);
        const key = requireKey(request, reply);
        if (!key) return;
        const parsed = readRecordingSession(request.body);
        if (parsed.kind === 'invalid') return invalid(reply);
        if (parsed.kind === 'format')
          return sendError(
            reply,
            422,
            'unsupported_recording_format',
            'Recording sessions require 16 kHz mono FLAC.',
          );
        return sendIdempotent(
          reply,
          await openRecordingSession(
            database,
            storage,
            request.recordingOwner,
            parsed.input,
            key,
          ),
        );
      },
    );

    // The participant's own desktop says it captured nothing, so the Host does
    // not wait for a recording that does not exist. It needs no body: who and
    // which meeting are in the path.
    routes.put(
      '/api/v1/participants/:participantId/no-audio',
      {
        bodyLimit: 1_024,
        onRequest: [
          app.authenticate,
          authorizeResource('participantId', false),
        ],
      },
      async (request, reply) => {
        if (!database || !request.recordingOwner) return unavailable(reply);
        return sendOutcome(
          reply,
          await confirmNoAudio(database, request.recordingOwner),
        );
      },
    );

    // The same owner check as the upload routes, so an answer also says that
    // this person may still upload (REC-06).
    routes.get(
      '/api/v1/participants/:participantId/recording-evidence',
      {
        onRequest: [
          app.authenticate,
          authorizeResource('participantId', false),
        ],
      },
      async (request, reply) => {
        if (!database || !request.recordingOwner) return unavailable(reply);
        const evidence = await readRecordingEvidence(
          database,
          request.recordingOwner,
        );
        return (
          evidence ??
          sendError(
            reply,
            404,
            participantMissing.code,
            participantMissing.message,
          )
        );
      },
    );

    routes.put(
      '/api/v1/recording-sessions/:sessionId/chunks/:sequence',
      {
        bodyLimit: maxChunkBytes,
        onRequest: [
          app.authenticate,
          authorizeResource('sessionId'),
          mime('application/octet-stream'),
          admission.admit,
        ],
        preParsing: admission.receive,
        onResponse: admission.finished,
      },
      (request, reply) =>
        admission.handle(request, async () => {
          if (!database || !storage || !request.recordingOwner)
            return unavailable(reply);
          const { sessionId, sequence } = request.params as {
            sessionId: string;
            sequence: string;
          };
          const input = readChunk(sequence, request.headers);
          const bytes = request.body;
          if (!input || !Buffer.isBuffer(bytes)) return invalid(reply);
          if (sha256(bytes) !== input.sha256)
            return sendError(
              reply,
              422,
              'invalid_checksum',
              'The SHA-256 does not match the request body.',
            );
          const decoded = await validateFlac(bytes);
          if (decoded.kind === 'unavailable') return unavailable(reply);
          if (decoded.kind === 'busy') {
            reply.header('retry-after', '1');
            return sendError(
              reply,
              429,
              'audio_validation_busy',
              'Audio validation is busy. Retry shortly.',
            );
          }
          if (
            decoded.kind !== 'valid' ||
            decoded.durationMs !== input.durationMs
          )
            return sendError(
              reply,
              422,
              'invalid_flac',
              'Send an intact 16 kHz mono FLAC chunk of up to 30 seconds with the matching duration.',
            );
          return sendOutcome(
            reply,
            await storeChunk(
              database,
              storage,
              request.recordingOwner,
              sessionId.toLowerCase(),
              input,
              bytes,
              decoded.exactDurationMs,
            ),
          );
        }),
    );

    routes.put(
      '/api/v1/recording-sessions/:sessionId/finalization',
      {
        bodyLimit: 256 * 1024,
        onRequest: [
          app.authenticate,
          authorizeResource('sessionId', false),
          mime('application/json'),
        ],
      },
      async (request, reply) => {
        if (!database || !request.recordingOwner) return unavailable(reply);
        const input = readRecordingFinalize(request.body);
        if (!input) return invalid(reply);
        const { sessionId } = request.params as { sessionId: string };
        return sendOutcome(
          reply,
          await sealRecordingSession(
            database,
            request.recordingOwner,
            sessionId.toLowerCase(),
            input,
          ),
        );
      },
    );

    routes.get(
      '/api/v1/recording-sessions/:sessionId',
      { onRequest: [app.authenticate] },
      async (request, reply) => {
        if (!database || !request.identity) return unavailable(reply);
        const { sessionId } = request.params as { sessionId: unknown };
        if (!isUuid(sessionId)) return invalid(reply);
        const [row] = await database
          .select({
            session: recordingSessions,
            userId: participants.userId,
            projectId: participants.projectId,
            hostUserId: meetings.hostUserId,
          })
          .from(recordingSessions)
          .innerJoin(
            participants,
            eq(participants.id, recordingSessions.participantId),
          )
          .innerJoin(meetings, eq(meetings.id, participants.meetingId))
          .where(eq(recordingSessions.id, sessionId.toLowerCase()));
        if (!row)
          return sendError(
            reply,
            404,
            recordingMissing.code,
            recordingMissing.message,
          );
        // The recording owner and the current Meeting Host can read status.
        await authorizeProject(
          database,
          request,
          reply,
          row.projectId,
          'recordings.writeOwn',
          recordingMissing,
        );
        if (reply.sent) return;
        const userId = request.identity.user.id;
        if (row.userId !== userId && row.hostUserId !== userId)
          return sendError(
            reply,
            403,
            'meeting_host_required',
            'Only the Host may see another participant’s recording status.',
          );
        return recordingStatus(database, row.session);
      },
    );
    done();
  });
  return {
    /** Releases the audio ownership lock. */
    close: () => storage?.close(),
    /**
     * The one audio storage of this process, once the public app is ready. The
     * worker listener reads through it and never opens a second owner (ADR 030).
     */
    storage: (): AudioStorage | undefined => storage,
    /** Runs one audio purge pass now. A pass already running is shared. */
    purgeAudio,
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    recordingOwner: {
      participantId: string;
      projectId: string;
      userId: string;
    } | null;
  }
}
