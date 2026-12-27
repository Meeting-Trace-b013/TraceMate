import type {
  SavedSummaryLanguage,
  SummaryLanguagePreference,
} from '@tracemate/contracts';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { summaryLanguageTags, userPreferences } from '../../db/schema.js';
import { fields } from '../meetings/inputs.js';
import { sendError } from '../projects/authorization.js';

export const summaryLanguagePath = '/api/v1/users/me/summary-language';

/** The one language a person reads summaries and item titles in, or undefined for any other body. */
export function readSummaryLanguage(
  value: unknown,
): SummaryLanguagePreference | undefined {
  const input = fields(value, ['language']);
  const language = summaryLanguageTags.find((tag) => tag === input?.language);
  return language && { language };
}

/**
 * The account's own reading language, for summaries and item titles (ADR 041).
 * It changes only what this person reads: both languages are already stored.
 * The summary read route applies the choice; the desktop picks each title. A repeat of the same choice is safe,
 * so the route needs no idempotency key.
 */
export function registerPreferences(
  app: FastifyInstance,
  database: ApiDatabase | null,
): void {
  const invalidInput = (reply: FastifyReply) =>
    sendError(reply, 400, 'invalid_input', 'language must be ar or en.');

  app.get(
    summaryLanguagePath,
    { preHandler: app.authenticate },
    async (request, reply) => {
      if (!database || !request.identity)
        return sendError(
          reply,
          503,
          'preferences_unavailable',
          'Preferences are unavailable.',
        );
      const [saved] = await database
        .select({ language: userPreferences.summaryLanguage })
        .from(userPreferences)
        .where(eq(userPreferences.userId, request.identity.user.id));
      const body: SavedSummaryLanguage = { language: saved?.language ?? null };
      return reply.send(body);
    },
  );

  app.put(
    summaryLanguagePath,
    {
      bodyLimit: 1_024,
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
            'The summary language request exceeds the size limit.',
          );
        if (error.statusCode === 415)
          return sendError(
            reply,
            415,
            'unsupported_media_type',
            'Use an application/json request body.',
          );
        request.log.error('Summary language request failed.');
        return sendError(
          reply,
          500,
          'unexpected_error',
          'An unexpected error occurred.',
        );
      },
    },
    async (request, reply) => {
      if (!database || !request.identity)
        return sendError(
          reply,
          503,
          'preferences_unavailable',
          'Preferences are unavailable.',
        );
      const input = readSummaryLanguage(request.body);
      if (!input) return invalidInput(reply);
      const choice = { summaryLanguage: input.language };
      await database
        .insert(userPreferences)
        .values({ userId: request.identity.user.id, ...choice })
        .onConflictDoUpdate({ target: userPreferences.userId, set: choice });
      return reply.send(input);
    },
  );
}
