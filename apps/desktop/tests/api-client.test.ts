import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { createApiTransport } from '../src/main/api-client';
import {
  isAuthSession,
  isMeeting,
  isMeetingPage,
  isMeetingParticipant,
  isOwnParticipant,
  isProjectMemberPage,
  isProjectPage,
  isRecordingConsentStatus,
} from '../src/main/api-validation';
import { resolveApiOrigin } from '../src/main/backend-health';
import {
  authSession,
  meeting,
  ownParticipant,
  participant,
  project,
  projectId,
  secretToken,
  userId,
} from './fakes/api';

const origin = new URL('http://127.0.0.1:3100');

function transportWith(
  fetch: typeof globalThis.fetch,
  base: URL | null = origin,
) {
  return createApiTransport({ origin: () => base, fetch, timeoutMs: 1_000 });
}

describe('createApiTransport', () => {
  it('sends JSON with the bearer token and idempotency key and refuses redirects', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json(project(), { status: 201 }),
    );
    const response = await transportWith(fetch)({
      method: 'POST',
      path: '/api/v1/projects',
      token: secretToken,
      body: { name: 'Graduation project' },
      idempotencyKey: 'request-1',
    });

    expect(response).toEqual({ kind: 'ok', status: 201, body: project() });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe('http://127.0.0.1:3100/api/v1/projects');
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      body: JSON.stringify({ name: 'Graduation project' }),
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${secretToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'request-1',
      },
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('omits the body and authorization when not given', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response(null, { status: 204 }),
    );
    expect(
      await transportWith(fetch)({ method: 'DELETE', path: '/api/v1/x' }),
    ).toEqual({ kind: 'ok', status: 204, body: null });
    const headers = fetch.mock.calls[0]?.[1]?.headers;
    expect(headers).toEqual({ accept: 'application/json' });
  });

  it('returns the API error body when it matches the envelope', async () => {
    const error = {
      error: 'Not Found',
      message: 'Missing.',
      code: 'project_not_found',
    };
    const found = await transportWith(async () =>
      Response.json(error, { status: 404 }),
    )({ method: 'GET', path: '/api/v1/projects/x' });
    expect(found).toEqual({ kind: 'error', status: 404, error });

    const opaque = await transportWith(
      async () => new Response('<html>bad gateway</html>', { status: 502 }),
    )({ method: 'GET', path: '/api/v1/projects' });
    expect(opaque).toEqual({ kind: 'error', status: 502, error: null });
  });

  it('reports network failures, timeouts and unusable configuration', async () => {
    const refused = transportWith(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await refused({ method: 'GET', path: '/api/v1/projects' })).toEqual({
      kind: 'network',
      transportDiagnostic: {
        stage: 'response_headers',
        errorNames: ['TypeError'],
        errorCodes: [],
        codesComplete: false,
      },
    });

    const fetch = vi.fn<typeof globalThis.fetch>();
    expect(
      await transportWith(
        fetch,
        null,
      )({ method: 'GET', path: '/api/v1/projects' }),
    ).toEqual({ kind: 'configuration' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps a success body that is not JSON for validation to reject', async () => {
    const response = await transportWith(
      async () => new Response('not json', { status: 200 }),
    )({ method: 'GET', path: '/api/v1/projects' });
    expect(response).toEqual({ kind: 'ok', status: 200, body: undefined });
  });

  it.each(['headers', 'body'] as const)(
    'distinguishes a timeout while waiting for the response %s',
    async (stage) => {
      const transport = createApiTransport({
        origin: () => origin,
        timeoutMs: 15,
        fetch: async (_url, init) => {
          const signal = init!.signal!;
          if (stage === 'headers') {
            return new Promise<Response>((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), {
                once: true,
              });
            });
          }
          return new Response(
            new ReadableStream({
              start(controller) {
                signal.addEventListener(
                  'abort',
                  () => controller.error(signal.reason),
                  { once: true },
                );
              },
            }),
          );
        },
      });
      // AbortSignal's timer is unref'ed. A bounded watchdog keeps this test
      // alive even when the mock response has no open socket.
      const watchdog = setTimeout(() => undefined, 100);
      try {
        expect(
          await transport({ method: 'GET', path: '/api/v1/projects' }),
        ).toEqual({
          kind: 'timeout',
          status: stage === 'body' ? 200 : undefined,
          transportDiagnostic: {
            stage: stage === 'body' ? 'response_body' : 'response_headers',
            errorNames: ['TimeoutError'],
            errorCodes: [],
            codesComplete: false,
          },
        });
      } finally {
        clearTimeout(watchdog);
      }
    },
  );

  it('retains a known HTTP error even with an unreadable proxy response body', async () => {
    const response = await transportWith(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError('private transport error'));
            },
          }),
          { status: 502 },
        ),
    )({ method: 'GET', path: '/api/v1/projects' });
    expect(response).toEqual({ kind: 'error', status: 502, error: null });
  });

  it('only emits allowlisted labels from nested DNS and TLS failures', async () => {
    const dns = Object.assign(new Error('private-dns-message'), {
      code: 'EAI_AGAIN',
      hostname: 'private-hostname',
    });
    const tls = Object.assign(new Error('private-certificate-details'), {
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
    const unknown = Object.assign(new Error('private-stack'), {
      name: 'PrivateError',
      code: 'PRIVATE_TOKEN',
    });
    const transport = transportWith(async () => {
      throw new TypeError('private-request', {
        cause: new AggregateError([dns, tls, unknown], 'private-aggregate'),
      });
    });
    expect(
      await transport({ method: 'GET', path: '/api/v1/projects' }),
    ).toEqual({
      kind: 'network',
      transportDiagnostic: {
        stage: 'response_headers',
        errorNames: ['TypeError', 'AggregateError', 'Error'],
        errorCodes: ['EAI_AGAIN', 'ERR_TLS_CERT_ALTNAME_INVALID'],
        codesComplete: false,
      },
    });
  });

  it.each(['response_headers', 'response_body'] as const)(
    'reports an actual TCP reset at %s on a reused connection',
    async (stage) => {
      let firstSocket: Socket | undefined;
      let reused = false;
      const server = createServer((request, response) => {
        if (!firstSocket) {
          firstSocket = request.socket;
          response.end('{}');
          return;
        }
        reused = request.socket === firstSocket;
        if (stage === 'response_headers') {
          request.socket.resetAndDestroy();
          return;
        }
        response.writeHead(200, { 'content-length': 64 });
        response.write('{');
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      try {
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Missing port.');
        const transport = createApiTransport({
          origin: () => new URL(`http://127.0.0.1:${address.port}`),
          timeoutMs: 2_000,
          fetch: async (input, init) => {
            const response = await fetch(input, init);
            if (stage === 'response_body' && reused)
              firstSocket?.resetAndDestroy();
            return response;
          },
        });
        const request = {
          method: 'GET',
          path: '/api/v1/meetings/test/participants/me',
        } as const;
        expect(await transport(request)).toMatchObject({
          kind: 'ok',
          status: 200,
        });
        // Give Undici one turn to return the completed request's socket to its pool.
        await new Promise<void>((resolve) => setImmediate(resolve));
        const failure = await transport(request);
        expect(reused).toBe(true);
        expect(failure).toMatchObject({
          kind: 'network',
          status: stage === 'response_body' ? 200 : undefined,
          transportDiagnostic: {
            stage,
            codesComplete: true,
            errorNames: expect.arrayContaining(['TypeError']),
            errorCodes: expect.arrayContaining([
              expect.stringMatching(/^(ECONNRESET|UND_ERR_SOCKET)$/),
            ]),
          },
        });
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );
});

describe('resolveApiOrigin', () => {
  it('accepts HTTPS and loopback HTTP origins only', () => {
    expect(resolveApiOrigin('https://api.example.test')?.origin).toBe(
      'https://api.example.test',
    );
    expect(resolveApiOrigin('http://localhost:3000/')?.origin).toBe(
      'http://localhost:3000',
    );
    expect(resolveApiOrigin('http://api.example.test')).toBeNull();
    expect(resolveApiOrigin('https://api.example.test/base')).toBeNull();
    expect(resolveApiOrigin('not a url')).toBeNull();
  });
});

describe('response validation', () => {
  it('accepts the contract shapes', () => {
    expect(isAuthSession(authSession())).toBe(true);
    expect(isProjectPage({ items: [project()], nextCursor: null })).toBe(true);
    expect(
      isProjectMemberPage({
        items: [
          {
            projectId,
            userId,
            displayName: 'سارة أحمد',
            roleKey: 'co_leader',
            canReview: false,
            joinedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        nextCursor: 'c',
      }),
    ).toBe(true);
    expect(isMeetingPage({ items: [meeting()], nextCursor: null })).toBe(true);
    expect(isMeetingParticipant(participant({ conferenceApp: null }))).toBe(
      true,
    );
    expect(isOwnParticipant(ownParticipant({ consentState: 'granted' }))).toBe(
      true,
    );
    expect(isOwnParticipant(ownParticipant({ consentState: 'pending' }))).toBe(
      true,
    );
    expect(
      isRecordingConsentStatus({
        noticeVersion: 'recording-v2',
        state: 'consented',
        decidedAt: '2026-12-06T11:05:01.000Z',
      }),
    ).toBe(true);
    expect(
      isRecordingConsentStatus({
        noticeVersion: 'recording-v2',
        state: 'never_asked',
        decidedAt: null,
      }),
    ).toBe(true);
  });

  it('rejects missing fields, unknown enums and wrong types', () => {
    expect(
      isProjectMemberPage({
        items: [
          {
            projectId,
            userId,
            displayName: 'Mona Adel',
            roleKey: 'member',
            joinedAt: '2026-12-01T00:00:00Z',
          },
        ],
        nextCursor: null,
      }),
    ).toBe(false);
    const withoutToken: Record<string, unknown> = { ...authSession() };
    delete withoutToken.accessToken;
    expect(isAuthSession(withoutToken)).toBe(false);
    expect(isAuthSession({ ...authSession(), expiresAt: 'tomorrow' })).toBe(
      false,
    );
    expect(isMeeting(meeting({ status: 'live' as 'in_progress' }))).toBe(false);
    expect(isMeeting({ ...meeting(), endedAt: undefined })).toBe(false);
    expect(
      isProjectMemberPage({
        items: [
          {
            projectId,
            userId,
            displayName: 'Mona Adel',
            roleKey: 'admin',
            canReview: false,
            joinedAt: '2026-12-01T00:00:00Z',
          },
        ],
        nextCursor: null,
      }),
    ).toBe(false);
    expect(
      isProjectMemberPage({
        items: [
          {
            projectId,
            userId,
            roleKey: 'member',
            canReview: false,
            joinedAt: '2026-12-01T00:00:00Z',
          },
        ],
        nextCursor: null,
      }),
    ).toBe(false);
    expect(isProjectPage({ items: [project()] })).toBe(false);
    expect(isProjectPage([project()])).toBe(false);
    expect(
      isMeetingParticipant(participant({ conferenceApp: 'webex' as 'other' })),
    ).toBe(false);
    // A grant names the window's opening grant, and nothing else names one.
    expect(
      isOwnParticipant(
        ownParticipant({ consentState: 'granted', consentId: null }),
      ),
    ).toBe(false);
    expect(
      isOwnParticipant(
        ownParticipant({ consentState: 'withdrawn', consentId: 'grant' }),
      ),
    ).toBe(false);
    expect(isOwnParticipant(participant({ consentState: 'granted' }))).toBe(
      false,
    );
    expect(
      isRecordingConsentStatus({
        noticeVersion: 'recording-v2',
        state: 'granted',
        decidedAt: null,
      }),
    ).toBe(false);
    expect(
      isRecordingConsentStatus({
        noticeVersion: '',
        state: 'consented',
        decidedAt: null,
      }),
    ).toBe(false);
  });
});
