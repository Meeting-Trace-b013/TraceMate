import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import {
  capabilityMatrix,
  hasCapability,
  projectRoles,
} from '../src/modules/projects/capabilities.js';
import {
  decodeCursor,
  encodeCursor,
  readAiSettings,
  readIdempotencyKey,
  readMemberAdd,
  readMemberUpsert,
  readProjectCreate,
} from '../src/modules/projects/inputs.js';
import { buildServer } from '../src/server.js';

const projectId = '83a376b2-aece-464e-8e9c-6cd355f35bf7';
const settings = {
  speechLanguage: 'arabic',
  summaryLanguage: 'meeting_language',
  vocabulary: [],
};

describe('project capability matrix', () => {
  it('grants each role exactly the approved capabilities', () => {
    const granted = Object.fromEntries(
      projectRoles.map((role) => [
        role,
        Object.keys(capabilityMatrix).filter((capability) =>
          hasCapability(role, capability as keyof typeof capabilityMatrix),
        ),
      ]),
    );
    expect(granted).toEqual({
      owner: [
        'project.read',
        'members.read',
        'members.manage',
        'settings.manage',
        'meetings.read',
        'meetings.manage',
        'meetings.join',
        'attendance.read',
        'recordings.writeOwn',
        'presence.reportOwn',
        'recordings.readCoverage',
        'processing.request',
        'processing.rerun',
        'processing.read',
        'transcripts.read',
        'summaries.read',
        'reviews.read',
        'reviews.write',
      ],
      leader: [
        'project.read',
        'members.read',
        'meetings.read',
        'meetings.manage',
        'meetings.start',
        'meetings.join',
        'attendance.read',
        'recordings.writeOwn',
        'presence.reportOwn',
        'recordings.readCoverage',
        'processing.request',
        'processing.rerun',
        'processing.read',
        'transcripts.read',
        'summaries.read',
        'reviews.read',
        'reviews.write',
      ],
      reviewer: [
        'project.read',
        'members.read',
        'meetings.read',
        'meetings.join',
        'recordings.writeOwn',
        'presence.reportOwn',
        'processing.read',
        'transcripts.read',
        'summaries.read',
        'reviews.read',
        'reviews.write',
      ],
      member: [
        'project.read',
        'members.read',
        'meetings.read',
        'meetings.join',
        'recordings.writeOwn',
        'presence.reportOwn',
        'processing.read',
        'transcripts.read',
        'summaries.read',
      ],
    });
  });
});

describe('project input validation', () => {
  it('trims and bounds project names and rejects unknown fields', () => {
    expect(readProjectCreate({ name: '  Capstone  ' })).toEqual({
      name: 'Capstone',
    });
    for (const invalid of [
      undefined,
      null,
      [],
      'name',
      {},
      { name: '' },
      { name: '   ' },
      { name: 7 },
      { name: 'x'.repeat(101) },
      { name: 'line\nbreak' },
      { name: 'nul\u0000byte' },
      { name: 'Capstone', ownerId: projectId },
    ]) {
      expect(readProjectCreate(invalid)).toBeUndefined();
    }
    expect(readProjectCreate({ name: 'x'.repeat(100) })).toBeDefined();
  });

  it('normalizes member emails and accepts only supported roles', () => {
    expect(
      readMemberAdd({ email: '  Person@Example.TEST ', roleKey: 'reviewer' }),
    ).toEqual({ email: 'person@example.test', roleKey: 'reviewer' });
    for (const invalid of [
      { email: 'person@example.test' },
      { email: 'not-an-email', roleKey: 'member' },
      { email: 'person@example.test', roleKey: 'admin' },
      { email: 'person@example.test', roleKey: 'MEMBER' },
      { email: 'person@example.test', roleKey: 'member', userId: projectId },
    ]) {
      expect(readMemberAdd(invalid)).toBeUndefined();
    }
    expect(readMemberUpsert({ roleKey: 'leader' })).toEqual({
      roleKey: 'leader',
    });
    expect(readMemberUpsert({ roleKey: 'leader', userId: projectId })).toBe(
      undefined,
    );
  });

  it('validates language settings and vocabulary separately', () => {
    expect(
      readAiSettings({ ...settings, vocabulary: ['  API  ', 'مشروع'] }),
    ).toEqual({
      kind: 'valid',
      settings: { ...settings, vocabulary: ['API', 'مشروع'] },
    });
    for (const malformed of [
      null,
      {},
      { ...settings, speechLanguage: 'french' },
      { ...settings, summaryLanguage: 'mixed' },
      { ...settings, vocabulary: 'API' },
      { ...settings, vocabulary: [1] },
      { ...settings, extra: true },
    ]) {
      expect(readAiSettings(malformed)).toEqual({ kind: 'malformed' });
    }
    for (const vocabulary of [
      [''],
      ['   '],
      ['same', 'same'],
      ['x'.repeat(101)],
      ['bad\u0000'],
      Array.from({ length: 201 }, (_, index) => `term-${index}`),
    ]) {
      expect(readAiSettings({ ...settings, vocabulary })).toEqual({
        kind: 'invalid_vocabulary',
      });
    }
    expect(
      readAiSettings({
        ...settings,
        vocabulary: Array.from({ length: 200 }, (_, index) => `term-${index}`),
      }).kind,
    ).toBe('valid');
  });

  it('accepts bounded printable idempotency keys and opaque cursors', () => {
    expect(readIdempotencyKey('retry-1')).toBe('retry-1');
    expect(readIdempotencyKey('x'.repeat(128))).toBeDefined();
    for (const invalid of [undefined, '', 'x'.repeat(129), 'café', ['a']]) {
      expect(readIdempotencyKey(invalid)).toBeUndefined();
    }
    expect(decodeCursor(undefined)).toBeNull();
    expect(decodeCursor(encodeCursor(projectId))).toBe(projectId);
    for (const invalid of [
      '',
      'not-base64!',
      encodeCursor('not-a-uuid'),
      ['a'],
    ]) {
      expect(decodeCursor(invalid)).toBeUndefined();
    }
  });
});

describe('project routes without persistence or a session', () => {
  const requests = [
    { method: 'GET', url: '/api/v1/projects' },
    { method: 'POST', url: '/api/v1/projects', payload: { name: 'A' } },
    { method: 'GET', url: `/api/v1/projects/${projectId}` },
    { method: 'GET', url: `/api/v1/projects/${projectId}/members` },
    {
      method: 'POST',
      url: `/api/v1/projects/${projectId}/members`,
      payload: { email: 'a@example.test', roleKey: 'member' },
    },
    {
      method: 'PUT',
      url: `/api/v1/projects/${projectId}/members/${projectId}`,
      payload: { roleKey: 'member' },
    },
    {
      method: 'PUT',
      url: `/api/v1/projects/${projectId}/ai-settings`,
      payload: settings,
    },
  ] as const;

  it.each(requests)(
    'reports $method $url as unavailable without a database',
    async (request) => {
      const app = buildServer(readApiConfig({ API_LOG_LEVEL: 'silent' }));
      try {
        const response = await app.inject(request);
        expect(response.statusCode).toBe(503);
        expect(response.json()).toMatchObject({ code: 'auth_unavailable' });
      } finally {
        await app.close();
      }
    },
  );

  it.each(requests)(
    'requires a bearer token for $method $url',
    async (request) => {
      const app = buildServer(
        readApiConfig({
          API_LOG_LEVEL: 'silent',
          DATABASE_URL: 'postgresql://127.0.0.1:1/tracemate',
          JWT_SECRET: randomBytes(32).toString('base64url'),
        }),
      );
      try {
        const anonymous = await app.inject(request);
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json()).toMatchObject({ code: 'invalid_session' });
        const forged = await app.inject({
          ...request,
          headers: { authorization: 'Bearer not.a.token' },
        });
        expect(forged.statusCode).toBe(401);
        expect(app.database?.$client.totalCount).toBe(0);
      } finally {
        await app.close();
      }
    },
  );
});
