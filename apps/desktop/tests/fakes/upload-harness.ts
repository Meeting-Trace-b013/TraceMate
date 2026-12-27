/**
 * Shared fixtures for the upload queue tests (Task 3.6): a real SQLite store
 * on a temporary directory, synthetic FLAC chunks and a fake API that follows
 * the server's session and chunk rules (ADR 018) closely enough to test the
 * queue's behavior against them.
 */
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as realSleep } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import type {
  OwnAttendance,
  OwnParticipant,
  RecordingEvidence,
} from '@tracemate/contracts';
import type { UploadAccount } from '../../src/main/account-service';
import type {
  ApiRequest,
  ApiResponse,
  ApiTransport,
} from '../../src/main/api-client';
import { encodeRecordingChunk } from '../../src/main/recorder/recorder-service';
import {
  createRecordingStore,
  type JournaledClockSample,
  type RecordingSessionWriter,
} from '../../src/main/recorder/recording-store';
import type {
  UploadJournal,
  UploadScope,
} from '../../src/main/upload/upload-journal';
import {
  createUploadManager,
  type UploadLogEvent,
  type UploadManager,
  type UploadManagerOptions,
} from '../../src/main/upload/upload-manager';
import type { UploadStatus } from '../../src/upload';
import { tone } from './audio';
import {
  ok,
  apiError,
  meetingId,
  ownParticipant,
  participantId,
  userId,
} from './api';

export const apiOrigin = 'https://api.example';
export const token = 'secret-token-must-never-be-stored';
export const consentId = '66666666-6666-4666-8666-666666666666';
export const firstStart = '2026-12-10T10:00:00.000Z';
export const scope: UploadScope = {
  apiOrigin,
  accountId: userId,
  meetingId,
  participantId,
};
export const scopeInput = { meetingId, participantId };

export const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

/** One-second chunks, each with its own tone so every chunk differs. */
export function chunkBytes(index: number): Uint8Array {
  return encodeRecordingChunk(tone(16_000, 200 + index * 40));
}

export interface StoredChunk {
  sha256: string;
  startOffsetMs: number;
  durationMs: number;
  byteLength: number;
  bytes: Uint8Array;
  receivedAt: string;
}

type Scripted =
  ApiResponse | ((request: ApiRequest) => ApiResponse | Promise<ApiResponse>);

/**
 * A fake API. By default it behaves like the real intake: it opens one
 * session per participant (replaying the same session for the same
 * Idempotency-Key), stores a chunk once per sequence, answers 200 for an
 * identical replay and 409 for a conflict. `script` queues one-off responses
 * that take precedence over the default behavior.
 */
export class FakeApi {
  requests: ApiRequest[] = [];
  sessions = new Map<string, { id: string; participantId: string }>();
  byKey = new Map<string, string>();
  private keyBodies = new Map<string, string>();
  chunks = new Map<string, StoredChunk>();
  /** Sealed manifests by API session, as the request body was sent. */
  manifests = new Map<string, string>();
  private queue: Scripted[] = [];
  /** Respond to the next requests of this kind, in order. */
  scriptFor: { match: (request: ApiRequest) => boolean; response: Scripted }[] =
    [];
  /** Commit the request on the server, then lose the response. */
  loseResponses = 0;
  /**
   * The authoritative meeting end. When set, a chunk whose nominal end
   * (session start + offset + duration) passes it is refused with 422
   * `invalid_recording_timing`, as the API's intake does (ADR 018).
   */
  meetingEndedAtMs: number | null = null;
  /**
   * What the server recorded about consent and the Host's recording. When
   * set, sessions and chunks are judged by it as the API's intake does.
   */
  evidence: RecordingEvidence | null = null;
  private sessionStarts = new Map<string, number>();
  private sessionBounds = new Map<string, number>();

  /** The recording evidence reads, in order. */
  checks() {
    return this.requests.filter((request) =>
      request.path.endsWith('/recording-evidence'),
    );
  }

  private inWindow(start: number, end: number) {
    return this.evidence!.recordingWindows.some(
      (window) =>
        Date.parse(window.startedAt) <= start &&
        (window.stoppedAt === null || Date.parse(window.stoppedAt) >= end),
    );
  }

  private refuseOpen(body: Record<string, unknown>): ApiResponse | null {
    const { evidence } = this;
    if (!evidence) return null;
    const start = Date.parse(String(body.startedAt));
    const earliest = start - Number(body.clockUncertaintyMs);
    const span = evidence.consentWindows.find(
      (window) => window.consentId === body.consentId,
    );
    if (
      !span ||
      (span.closedAt !== null && earliest >= Date.parse(span.closedAt))
    )
      return apiError(403, 'recording_consent_required');
    if (
      earliest < Date.parse(span.grantedAt) ||
      earliest < Date.parse(evidence.meetingStartedAt ?? '') ||
      start > Date.now()
    )
      return apiError(422, 'invalid_recording_timing');
    return this.inWindow(start, start)
      ? null
      : apiError(403, 'group_recording_inactive');
  }

  private refuseChunk(
    sessionId: string,
    offset: number,
    duration: number,
  ): ApiResponse | null {
    if (!this.evidence) return null;
    const start = this.sessionStarts.get(sessionId)! + offset;
    const bound = this.sessionBounds.get(sessionId)!;
    const span = this.evidence.consentWindows.findLast(
      (window) => Date.parse(window.grantedAt) <= start - bound,
    );
    if (!span) return apiError(422, 'invalid_recording_timing');
    if (
      span.closedAt !== null &&
      start + duration > Date.parse(span.closedAt) + bound + 2_000
    )
      return apiError(403, 'recording_consent_required');
    return this.inWindow(start, start + duration)
      ? null
      : apiError(422, 'invalid_recording_timing');
  }

  script(...responses: Scripted[]) {
    this.queue.push(...responses);
  }

  scriptWhen(
    match: (request: ApiRequest) => boolean,
    ...responses: Scripted[]
  ) {
    for (const response of responses) this.scriptFor.push({ match, response });
  }

  puts() {
    return this.requests.filter((request) => request.method === 'PUT');
  }

  posts() {
    return this.requests.filter((request) => request.method === 'POST');
  }

  /** Requests that say nothing was recorded, in order. */
  noAudio() {
    return this.requests.filter((request) =>
      request.path.endsWith('/no-audio'),
    );
  }

  /** Sealing requests, in order. */
  seals() {
    return this.requests.filter((request) =>
      request.path.endsWith('/finalization'),
    );
  }

  transport: ApiTransport = async (request) => {
    this.requests.push(request);
    const index = this.scriptFor.findIndex((entry) => entry.match(request));
    if (index >= 0) {
      const [entry] = this.scriptFor.splice(index, 1);
      return typeof entry!.response === 'function'
        ? entry!.response(request)
        : entry!.response;
    }
    const next = this.queue.shift();
    if (next) return typeof next === 'function' ? next(request) : next;
    const response = this.respond(request);
    if (this.loseResponses > 0) {
      this.loseResponses -= 1;
      return { kind: 'network' };
    }
    return response;
  };

  respond(request: ApiRequest): ApiResponse {
    if (
      request.method === 'GET' &&
      request.path.endsWith('/recording-evidence')
    )
      return this.evidence ? ok(this.evidence) : apiError(404, 'not_found');
    if (
      request.method === 'POST' &&
      request.path.endsWith('/recording-sessions')
    ) {
      const key = request.idempotencyKey ?? '';
      const existing = this.byKey.get(key);
      const participant = request.path.split('/')[4] ?? '';
      if (existing) {
        // The API keeps a digest of the request with its key.
        if (this.keyBodies.get(key) !== JSON.stringify(request.body))
          return apiError(409, 'idempotency_key_conflict');
        return ok(this.sessionBody(existing, request), 201);
      }
      for (const session of this.sessions.values()) {
        if (session.participantId === participant)
          return apiError(409, 'recording_already_open');
      }
      const refused = this.refuseOpen(request.body as Record<string, unknown>);
      if (refused) return refused;
      const id = randomUUID();
      this.sessions.set(id, { id, participantId: participant });
      this.sessionBounds.set(
        id,
        Number(
          (request.body as { clockUncertaintyMs?: unknown }).clockUncertaintyMs,
        ),
      );
      this.sessionStarts.set(
        id,
        Date.parse(String((request.body as { startedAt?: unknown }).startedAt)),
      );
      this.byKey.set(key, id);
      this.keyBodies.set(key, JSON.stringify(request.body));
      return ok(this.sessionBody(id, request), 201);
    }
    if (request.method === 'PUT' && request.path.endsWith('/no-audio')) {
      const participant = request.path.split('/')[4] ?? '';
      for (const session of this.sessions.values())
        if (session.participantId === participant)
          return apiError(409, 'recording_exists');
      return ok({
        participantId: participant,
        confirmedAt: new Date().toISOString(),
      });
    }
    const seal = /\/recording-sessions\/([^/]+)\/finalization$/u.exec(
      request.path,
    );
    if (request.method === 'PUT' && seal) return this.seal(seal[1]!, request);
    const match = /\/recording-sessions\/([^/]+)\/chunks\/(\d+)$/u.exec(
      request.path,
    );
    if (request.method === 'PUT' && match) {
      const [, sessionId = '', sequence = ''] = match;
      if (!this.sessions.has(sessionId))
        return apiError(404, 'recording_not_found');
      const bytes = request.binaryBody;
      const headers = request.headers ?? {};
      if (!bytes) return apiError(400, 'invalid_input');
      const digest = sha(bytes);
      if (digest !== headers['x-chunk-sha256'])
        return apiError(422, 'invalid_checksum');
      const key = `${sessionId}/${sequence}`;
      const startOffsetMs = Number(headers['x-chunk-start-ms']);
      const durationMs = Number(headers['x-chunk-duration-ms']);
      const sealed = this.manifests.get(sessionId);
      if (sealed && Number(sequence) >= JSON.parse(sealed).expectedChunkCount)
        return apiError(409, 'outside_recording_manifest');
      const sessionStart = this.sessionStarts.get(sessionId);
      if (
        this.meetingEndedAtMs !== null &&
        sessionStart !== undefined &&
        sessionStart + startOffsetMs + durationMs > this.meetingEndedAtMs
      )
        return apiError(422, 'invalid_recording_timing');
      const refused = this.refuseChunk(sessionId, startOffsetMs, durationMs);
      if (refused) return refused;
      const existing = this.chunks.get(key);
      if (existing) {
        if (
          existing.sha256 !== digest ||
          existing.startOffsetMs !== startOffsetMs ||
          existing.durationMs !== durationMs
        )
          return apiError(409, 'chunk_conflict');
        return ok(this.receipt(sessionId, Number(sequence), existing), 200);
      }
      const stored: StoredChunk = {
        sha256: digest,
        startOffsetMs,
        durationMs,
        byteLength: bytes.byteLength,
        bytes: Uint8Array.from(bytes),
        receivedAt: new Date().toISOString(),
      };
      this.chunks.set(key, stored);
      return ok(this.receipt(sessionId, Number(sequence), stored), 201);
    }
    throw new Error(`Unexpected request ${request.method} ${request.path}`);
  }

  private seal(sessionId: string, request: ApiRequest): ApiResponse {
    if (!this.sessions.has(sessionId))
      return apiError(404, 'recording_not_found');
    const body = JSON.stringify(request.body);
    const { expectedChunkCount } = request.body as {
      expectedChunkCount: number;
    };
    const existing = this.manifests.get(sessionId);
    const beyond = [...this.chunks.keys()].some((key) => {
      const [id, sequence] = key.split('/');
      return id === sessionId && Number(sequence) >= expectedChunkCount;
    });
    if (existing ? existing !== body : beyond)
      return apiError(409, 'recording_manifest_conflict');
    this.manifests.set(sessionId, body);
    return ok(
      {
        session: { id: sessionId, status: 'finalized', expectedChunkCount },
        missingSequenceRanges: [],
      },
      200,
    );
  }

  private sessionBody(id: string, request: ApiRequest) {
    const body = request.body as Record<string, unknown>;
    return {
      id,
      participantId: this.sessions.get(id)?.participantId,
      consentId: body.consentId,
      startedAt: body.startedAt,
      clockUncertaintyMs: body.clockUncertaintyMs,
      mediaType: 'audio/flac',
      sampleRateHz: 16_000,
      channelCount: 1,
      muteMode: body.muteMode,
      status: 'open',
      expectedChunkCount: null,
      captureGaps: [],
    };
  }

  private receipt(sessionId: string, sequence: number, chunk: StoredChunk) {
    return {
      sessionId,
      sequence,
      startOffsetMs: chunk.startOffsetMs,
      durationMs: chunk.durationMs,
      byteLength: chunk.byteLength,
      sha256: chunk.sha256,
      receivedAt: chunk.receivedAt,
    };
  }

  /** Stored chunks of the only session, by sequence. */
  stored(): { sequence: number; chunk: StoredChunk }[] {
    return [...this.chunks.entries()]
      .map(([key, chunk]) => ({
        sequence: Number(key.split('/')[1]),
        chunk,
      }))
      .sort((a, b) => a.sequence - b.sequence);
  }
}

export interface Harness {
  root: string;
  store: ReturnType<typeof createRecordingStore>;
  api: FakeApi;
  account: UploadAccount & { reject: ReturnType<typeof vi.fn> };
  accounts: UploadManagerOptions['accounts'] & {
    attendance: ReturnType<typeof vi.fn>;
  };
  state: {
    signedIn: boolean;
    consent: OwnParticipant | null;
    meetingStatus: OwnAttendance['meetingStatus'];
  };
  logs: UploadLogEvent[];
  statuses: UploadStatus[];
  manager(overrides?: Partial<UploadManagerOptions>): UploadManager;
  /** Records a local session with `count` one-second chunks. */
  record(options: RecordOptions): Promise<void>;
  /** Closes and reopens the store, like an app restart. */
  restart(): Promise<void>;
  journal(): Promise<UploadJournal>;
  dispose(): Promise<void>;
}

export interface RecordOptions {
  sessionId: string;
  count: number;
  startedAt?: string;
  openedAt?: string;
  firstSequence?: number;
  finish?: boolean;
  /** `strict` reproduces a journal from before ADR 042 retired Strict. */
  muteMode?: 'default' | 'strict';
  /** False: the session carries no grant, like one from before schema v8. */
  grant?: boolean;
  /** The grant the session began under. Defaults to `consentId`. */
  consentId?: string;
  accountId?: string;
  meetingId?: string;
  participantId?: string;
  /** The bound of the start. Defaults to 50. */
  clockUncertaintyMs?: number;
  /** Defaults to `assumed`, the laptop's own clock. */
  clockSource?: 'measured' | 'assumed';
  /** Server clock samples, journaled by media offset. */
  clockSamples?: JournaledClockSample[];
}

export const sessionOne = 'aaaaaaaa-0000-4000-8000-000000000001';
export const sessionTwo = 'aaaaaaaa-0000-4000-8000-000000000002';

export async function createHarness(): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'tracemate-upload-'));
  const open = () =>
    createRecordingStore({
      root: join(root, 'recordings'),
      platform: process.platform,
    });
  let store = open();
  await store.initialize();
  const api = new FakeApi();
  const logs: UploadLogEvent[] = [];
  const statuses: UploadStatus[] = [];
  const managers: UploadManager[] = [];
  const state: Harness['state'] = {
    signedIn: true,
    consent: ownParticipant({ consentState: 'granted' }),
    meetingStatus: 'in_progress',
  };
  const account = {
    userId,
    accessToken: token,
    isCurrent: () => state.signedIn,
    isExpired: () => false,
    reject: vi.fn(async () => {
      state.signedIn = false;
    }),
  } as Harness['account'];
  const accounts = {
    current: async () => (state.signedIn ? account : null),
    attendance: vi.fn(async (): Promise<unknown> => ({
      ok: true,
      value: {
        meetingStatus: state.meetingStatus,
        recordingStartedAt:
          state.meetingStatus === 'in_progress'
            ? '2026-01-01T00:00:00.000Z'
            : null,
        participant: state.consent,
      } satisfies OwnAttendance,
    })),
  } as unknown as Harness['accounts'];

  const harness: Harness = {
    root,
    get store() {
      return store;
    },
    api,
    account,
    accounts,
    state,
    logs,
    statuses,
    manager(overrides = {}) {
      const manager = createUploadManager({
        apiOrigin,
        journal: () => store.uploadJournal(),
        accounts,
        transport: api.transport,
        random: () => 0.5,
        newKey: () => randomUUID(),
        onStatus: (status) => statuses.push(status),
        log: (event) => logs.push(event),
        ...overrides,
      });
      managers.push(manager);
      return manager;
    },
    async record(options) {
      const writer: RecordingSessionWriter = store.openSession({
        id: options.sessionId,
        apiOrigin,
        accountId: options.accountId ?? userId,
        meetingId: options.meetingId ?? meetingId,
        participantId: options.participantId ?? participantId,
        openedAt: options.openedAt ?? firstStart,
        chunkDurationMs: 1_000,
        muteMode: options.muteMode ?? 'default',
        // Each local session keeps the grant it began under (ADR 037).
        consentId:
          options.grant === false ? null : (options.consentId ?? consentId),
      });
      const startedAt = options.startedAt ?? firstStart;
      const first = options.firstSequence ?? 0;
      for (let index = 0; index < options.count; index += 1) {
        await writer.writeChunk(
          {
            sequence: first + index,
            startOffsetMs: (first + index) * 1_000,
            durationMs: 1_000,
            sampleCount: 16_000,
            startedAt,
            clockUncertaintyMs: options.clockUncertaintyMs ?? 50,
            ...(options.clockSource && { clockSource: options.clockSource }),
          },
          chunkBytes(
            first + index + (options.sessionId === sessionTwo ? 50 : 0),
          ),
        );
      }
      if (options.clockSamples) writer.recordClockSamples(options.clockSamples);
      if (options.finish !== false)
        writer.finish(
          new Date(Date.parse(startedAt) + 60_000).toISOString(),
          'user',
        );
    },
    async restart() {
      for (const manager of managers.splice(0)) manager.dispose();
      await store.close();
      store = open();
      await store.initialize();
    },
    journal: () => store.uploadJournal(),
    async dispose() {
      for (const manager of managers.splice(0)) manager.dispose();
      await store.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  return harness;
}

/**
 * Lets real file I/O and queued promises run while timers stay fake. With a
 * predicate it waits for it for up to eight real seconds. Without one it
 * yields a fixed number of turns, each long enough for a loaded machine's file
 * system to answer.
 */
export async function settle(until?: () => boolean, turns = 400) {
  const started = performance.now();
  for (let turn = 0; ; turn += 1) {
    if (until?.()) return;
    if (until ? performance.now() - started > 8_000 : turn >= turns) break;
    await vi.advanceTimersByTimeAsync(0);
    await new Promise<void>((resolve) => setImmediate(resolve));
    // Real time for the file system to answer, without a sleep every turn.
    if (until && turn % 20 === 19) await realSleep(1);
  }
  if (!until) await realSleep(2);
}
