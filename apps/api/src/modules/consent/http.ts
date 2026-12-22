import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import { sendError } from '../projects/authorization.js';
import { requireKey, sendIdempotent } from '../projects/http.js';
import { readRecordingConsentChange } from './inputs.js';
import { changeRecordingConsent, readRecordingConsent } from './store.js';

export const recordingConsentPath = '/api/v1/users/me/recording-consent';

function unavailable(reply: FastifyReply) {
  return sendError(
    reply,
    503,
    'consent_unavailable',
    'Recording consent is unavailable.',
  );
}

function invalidInput(reply: FastifyReply) {
  return sendError(
    reply,
    400,
    'invalid_input',
    'The recording consent request is invalid.',
  );
}

/**
 * Settings → Privacy & Recording (ADR 037). The account reads and changes its
 * own recording consent. A change reaches the account's other devices and the
 * leaders' Live status at once through the realtime stream (ADR 038).
 */
export function registerRecordingConsent(
  app: FastifyInstance,
  database: ApiDatabase | null,
  events: EventPublisher = noEvents,
): void {
  const options = {
    bodyLimit: 1_024,
    onRequest: async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', 'no-store');
      const contentType = request.headers['content-type'];
      if (
        request.method === 'POST' &&
        contentType &&
        contentType.split(';', 1)[0]?.trim().toLowerCase() !==
          'application/json'
      )
        return sendError(
          reply,
          415,
          'unsupported_media_type',
          'Use an application/json request body.',
        );
    },
    preHandler: app.authenticate,
    errorHandler: (
      error: Error & { statusCode?: number },
      request: FastifyRequest,
      reply: FastifyReply,
    ) => {
      if (error.statusCode === 400) return invalidInput(reply);
      if (error.statusCode === 413)
        return sendError(
          reply,
          413,
          'body_too_large',
          'The recording consent request exceeds the size limit.',
        );
      if (error.statusCode === 415)
        return sendError(
          reply,
          415,
          'unsupported_media_type',
          'Use an application/json request body.',
        );
      request.log.error('Recording consent request failed.');
      return sendError(
        reply,
        500,
        'unexpected_error',
        'An unexpected error occurred.',
      );
    },
  };

  app.get(recordingConsentPath, options, async (request, reply) => {
    if (!database || !request.identity) return unavailable(reply);
    return reply.send(
      await readRecordingConsent(database, request.identity.user.id),
    );
  });

  app.post(recordingConsentPath, options, async (request, reply) => {
    if (!database || !request.identity) return unavailable(reply);
    const key = requireKey(request, reply);
    if (!key) return reply;
    const input = readRecordingConsentChange(request.body);
    if (!input) return invalidInput(reply);
    const userId = request.identity.user.id;
    const { result, effects } = await changeRecordingConsent(
      database,
      userId,
      input,
      key,
    );
    if (result.kind === 'success') {
      // A signal carries no data. The account's own devices read the new state
      // (a recording device stops at once on a withdrawal), and the people who
      // may read attendance see the changed meeting record.
      if (effects.accountChanged || effects.participantIds.length > 0)
        events.users([userId], 'consent');
      // A member who has not joined shows their account's consent in the
      // panel of every live meeting in their projects (FR-039).
      if (effects.accountChanged) events.accountConsent(userId);
      for (const participantId of effects.participantIds)
        events.participant(participantId, 'meeting-consent');
    }
    return sendIdempotent(reply, result);
  });
}
