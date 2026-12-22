import { STATUS_CODES } from 'node:http';
import fastifyJwt from '@fastify/jwt';
import type { AccountUser, APIError, AuthSession } from '@tracemate/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { grantLiveMeetings } from '../consent/store.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import {
  readAcceptAgreements,
  readRegistration,
  readSignIn,
} from './inputs.js';
import {
  acceptAgreements,
  isCurrent,
  readAgreementStatus,
  readCurrentPolicies,
} from './policies.js';
import {
  createSession,
  getActiveUser,
  registerAccount,
  revokeSession,
  sessionDurationSeconds,
} from './store.js';

const issuer = 'tracemate';
const audience = 'tracemate-api';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface AuthenticatedIdentity {
  user: AccountUser;
  sessionId: string;
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate(
      request: FastifyRequest,
      reply: FastifyReply,
    ): Promise<FastifyReply | void>;
  }

  interface FastifyRequest {
    identity: AuthenticatedIdentity | null;
  }
}

function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
) {
  if (status === 401) reply.header('www-authenticate', 'Bearer');
  return reply.code(status).send({
    error: STATUS_CODES[status] ?? 'Request Error',
    message,
    code,
  } satisfies APIError);
}

function invalidInput(reply: FastifyReply) {
  return sendError(reply, 400, 'invalid_input', 'Account input is invalid.');
}

function invalidSession(reply: FastifyReply) {
  return sendError(
    reply,
    401,
    'invalid_session',
    'A valid session is required.',
  );
}

function staleVersion(reply: FastifyReply) {
  return sendError(
    reply,
    409,
    'policy_version_stale',
    'The Terms, Privacy Policy or recording consent changed. Read the current text again.',
  );
}

function unavailable(reply: FastifyReply) {
  return sendError(
    reply,
    503,
    'auth_unavailable',
    'Authentication is unavailable.',
  );
}

function readClaims(value: unknown) {
  if (!value || typeof value !== 'object') return;
  if (
    !('sub' in value) ||
    typeof value.sub !== 'string' ||
    !uuid.test(value.sub) ||
    !('jti' in value) ||
    typeof value.jti !== 'string' ||
    !uuid.test(value.jti) ||
    !('iat' in value) ||
    typeof value.iat !== 'number' ||
    !Number.isSafeInteger(value.iat) ||
    !('exp' in value) ||
    typeof value.exp !== 'number' ||
    !Number.isSafeInteger(value.exp) ||
    value.exp - value.iat !== sessionDurationSeconds ||
    value.iat > Math.floor(Date.now() / 1000)
  )
    return;
  return {
    userId: value.sub,
    sessionId: value.jti,
    expiresAt: new Date(value.exp * 1000),
  };
}

export function registerAuthentication(
  app: FastifyInstance,
  database: ApiDatabase | null,
  signingKey: Buffer | undefined,
  /** The realtime publisher, which exists only after this registers. */
  events: () => EventPublisher = () => noEvents,
): void {
  if (signingKey) {
    void app.register(fastifyJwt, {
      secret: signingKey,
      sign: { algorithm: 'HS256', iss: issuer, aud: audience },
      verify: {
        algorithms: ['HS256'],
        allowedIss: issuer,
        allowedAud: audience,
        requiredClaims: ['sub', 'jti', 'iat', 'exp', 'iss', 'aud'],
      },
    });
  }

  app.decorateRequest('identity', null);
  app.decorate(
    'authenticate',
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', 'no-store');
      if (!database) return unavailable(reply);

      let decoded: unknown;
      try {
        decoded = await request.jwtVerify();
      } catch {
        return invalidSession(reply);
      }
      const claims = readClaims(decoded);
      if (!claims) return invalidSession(reply);

      try {
        const user = await getActiveUser(
          database,
          claims.userId,
          claims.sessionId,
          claims.expiresAt,
        );
        if (!user) return invalidSession(reply);
        request.identity = { user, sessionId: claims.sessionId };
      } catch {
        request.log.error('Could not verify the account session.');
        return unavailable(reply);
      }
    },
  );

  const options = {
    bodyLimit: 4_096,
    onRequest: async (_request: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', 'no-store');
    },
    errorHandler: (
      error: Error & { statusCode?: number },
      request: FastifyRequest,
      reply: FastifyReply,
    ) => {
      if (error.statusCode === 400) return invalidInput(reply);
      if (error.statusCode === 413) {
        return sendError(
          reply,
          413,
          'body_too_large',
          'Account request exceeds the size limit.',
        );
      }
      if (error.statusCode === 415) {
        return sendError(
          reply,
          415,
          'unsupported_media_type',
          'Use an application/json request body.',
        );
      }
      request.log.error('Account request failed.');
      return sendError(
        reply,
        500,
        'unexpected_error',
        'An unexpected error occurred.',
      );
    },
  };

  const jsonOptions = {
    ...options,
    onRequest: async (request: FastifyRequest, reply: FastifyReply) => {
      await options.onRequest(request, reply);
      const contentType = request.headers['content-type'];
      if (
        contentType &&
        contentType.split(';', 1)[0]?.trim().toLowerCase() !==
          'application/json'
      ) {
        return sendError(
          reply,
          415,
          'unsupported_media_type',
          'Use an application/json request body.',
        );
      }
    },
  };

  app.post('/api/v1/auth/accounts', jsonOptions, async (request, reply) => {
    const input = readRegistration(request.body);
    if (!input) return invalidInput(reply);
    if (!database) return unavailable(reply);
    // Every document must be the one the person was shown (ADR 037, C8).
    if (!isCurrent(input.agreements)) return staleVersion(reply);

    const user = await registerAccount(database, input);
    if (!user)
      return sendError(
        reply,
        409,
        'email_in_use',
        'Email is already registered.',
      );
    return reply.code(201).send(user);
  });

  app.post('/api/v1/auth/sessions', jsonOptions, async (request, reply) => {
    const input = readSignIn(request.body);
    if (!input) return invalidInput(reply);
    if (!database) return unavailable(reply);

    const session = await createSession(database, input);
    if (!session)
      return sendError(
        reply,
        401,
        'invalid_credentials',
        'Email or password is incorrect.',
      );
    const accessToken = app.jwt.sign({
      sub: session.user.id,
      jti: session.sessionId,
      iat: session.iat,
      exp: session.exp,
    });
    return reply.code(201).send({
      accessToken,
      expiresAt: session.expiresAt.toISOString(),
      user: session.user,
    } satisfies AuthSession);
  });

  // The current texts are public: a person reads them before an account exists.
  app.get('/api/v1/policies/current', options, async (_request, reply) => {
    if (!database) return unavailable(reply);
    const policies = await readCurrentPolicies(database);
    if (!policies) return unavailable(reply);
    return reply.send(policies);
  });

  const protectedOptions = { ...options, preHandler: app.authenticate };
  app.get('/api/v1/users/me', protectedOptions, async (request, reply) => {
    if (!request.identity) return invalidSession(reply);
    return reply.send(request.identity.user);
  });

  app.get(
    '/api/v1/users/me/agreements',
    protectedOptions,
    async (request, reply) => {
      if (!database || !request.identity) return invalidSession(reply);
      return reply.send(
        await readAgreementStatus(database, request.identity.user.id),
      );
    },
  );

  app.post(
    '/api/v1/users/me/agreements',
    { ...jsonOptions, preHandler: app.authenticate },
    async (request, reply) => {
      if (!database || !request.identity) return invalidSession(reply);
      const input = readAcceptAgreements(request.body);
      if (!input) return invalidInput(reply);
      const userId = request.identity.user.id;
      // A "yes" at the prompt reaches the live meetings the person already
      // attends, as a grant in Settings does (ADR 037).
      const granted: string[] = [];
      const result = await acceptAgreements(
        database,
        userId,
        input,
        async (transaction) => {
          granted.push(...(await grantLiveMeetings(transaction, userId)));
        },
      );
      if (result === 'policy_version_stale') return staleVersion(reply);
      // The account's other devices read their consent again.
      events().users([userId], 'consent');
      for (const id of granted) events().participant(id, 'meeting-consent');
      return reply.send(result);
    },
  );

  app.delete(
    '/api/v1/auth/sessions/current',
    protectedOptions,
    async (request, reply) => {
      if (!database || !request.identity) return invalidSession(reply);
      const { user, sessionId } = request.identity;
      if (!(await revokeSession(database, user.id, sessionId)))
        return invalidSession(reply);
      return reply.code(204).send();
    },
  );
}
