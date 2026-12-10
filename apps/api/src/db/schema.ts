import type {
  CaptureGap,
  JsonValue,
  ProcessingJob,
  ProcessingStage,
  ProjectAiSettings,
  RecordingClockSample,
} from '@tracemate/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: uuid().defaultRandom().primaryKey(),
    email: text().notNull().unique(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
  },
  (table) => [
    check(
      'users_normalized_email',
      sql`${table.email} <> '' AND ${table.email} = lower(btrim(${table.email}))`,
    ),
  ],
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('auth_sessions_user_id_idx').on(table.userId)],
);

export const projects = pgTable(
  'projects',
  {
    id: uuid().defaultRandom().primaryKey(),
    name: text().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    speechLanguage: text('speech_language').notNull().default('arabic'),
    summaryLanguage: text('summary_language')
      .notNull()
      .default('meeting_language'),
    vocabulary: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (table) => [
    check(
      'projects_name_valid',
      sql`${table.name} = btrim(${table.name}) AND char_length(${table.name}) BETWEEN 1 AND 100`,
    ),
    check(
      'projects_speech_language_valid',
      sql`${table.speechLanguage} IN ('arabic', 'english', 'mixed', 'auto')`,
    ),
    check(
      'projects_summary_language_valid',
      sql`${table.summaryLanguage} IN ('meeting_language', 'arabic', 'english')`,
    ),
    check(
      'projects_vocabulary_size',
      sql`cardinality(${table.vocabulary}) <= 200`,
    ),
  ],
);

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    roleKey: text('role_key').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    check(
      'project_members_role_valid',
      sql`${table.roleKey} IN ('owner', 'leader', 'reviewer', 'member')`,
    ),
    index('project_members_user_id_project_id_idx').on(
      table.userId,
      table.projectId,
    ),
    uniqueIndex('project_members_one_owner_idx')
      .on(table.projectId)
      .where(sql`${table.roleKey} = 'owner'`),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    operation: text().notNull(),
    resource: text().notNull(),
    key: text().notNull(),
    requestDigest: text('request_digest').notNull(),
    responseStatus: smallint('response_status'),
    responseBody: jsonb('response_body'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.actorId, table.operation, table.resource, table.key],
    }),
  ],
);

export const meetings = pgTable(
  'meetings',
  {
    id: uuid().defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    title: text().notNull(),
    status: text({ enum: ['scheduled', 'in_progress', 'ended'] })
      .notNull()
      .default('scheduled'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    unique('meetings_id_project_unique').on(table.id, table.projectId),
    index('meetings_project_id_id_idx').on(table.projectId, table.id),
    check('meetings_title_nonempty', sql`char_length(${table.title}) > 0`),
    check(
      'meetings_lifecycle_valid',
      sql`
      (${table.status} = 'scheduled' AND ${table.startedAt} IS NULL AND ${table.endedAt} IS NULL)
      OR (${table.status} = 'in_progress' AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NULL)
      OR (${table.status} = 'ended' AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NOT NULL
        AND ${table.endedAt} >= ${table.startedAt})
    `,
    ),
  ],
);

export const participants = pgTable(
  'participants',
  {
    id: uuid().defaultRandom().primaryKey(),
    meetingId: uuid('meeting_id').notNull(),
    projectId: uuid('project_id').notNull(),
    userId: uuid('user_id').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    conferenceApp: text('conference_app', {
      enum: ['teams', 'zoom', 'google_meet', 'discord', 'other'],
    }).notNull(),
    consentState: text('consent_state', {
      enum: ['pending', 'granted', 'declined', 'withdrawn'],
    })
      .notNull()
      .default('pending'),
    consentEventNumber: integer('consent_event_number').notNull().default(0),
  },
  (table) => [
    foreignKey({
      name: 'participants_meeting_project_fk',
      columns: [table.meetingId, table.projectId],
      foreignColumns: [meetings.id, meetings.projectId],
    }),
    foreignKey({
      name: 'participants_project_member_fk',
      columns: [table.projectId, table.userId],
      foreignColumns: [projectMembers.projectId, projectMembers.userId],
    }),
    unique('participants_meeting_user_unique').on(
      table.meetingId,
      table.userId,
    ),
    index('participants_meeting_id_id_idx').on(table.meetingId, table.id),
    index('participants_project_user_idx').on(table.projectId, table.userId),
    check(
      'participants_conference_app_valid',
      sql`${table.conferenceApp} IN ('teams', 'zoom', 'google_meet', 'discord', 'other')`,
    ),
    check(
      'participants_consent_valid',
      sql`
      (${table.consentState} = 'pending' AND ${table.consentEventNumber} = 0)
      OR (${table.consentState} IN ('granted', 'declined', 'withdrawn') AND ${table.consentEventNumber} > 0)
    `,
    ),
  ],
);

export const consentNotices = pgTable('consent_notices', {
  version: text().primaryKey(),
  text: text().notNull(),
});

export const consentRecords = pgTable(
  'consent_records',
  {
    id: uuid().defaultRandom().primaryKey(),
    participantId: uuid('participant_id')
      .notNull()
      .references(() => participants.id),
    eventNumber: integer('event_number').notNull(),
    decision: text({ enum: ['granted', 'declined', 'withdrawn'] }).notNull(),
    noticeVersion: text('notice_version')
      .notNull()
      .references(() => consentNotices.version),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [
    unique('consent_records_id_participant_unique').on(
      table.id,
      table.participantId,
    ),
    unique('consent_records_participant_event_unique').on(
      table.participantId,
      table.eventNumber,
    ),
    check('consent_records_event_positive', sql`${table.eventNumber} > 0`),
    check(
      'consent_records_decision_valid',
      sql`${table.decision} IN ('granted', 'declined', 'withdrawn')`,
    ),
  ],
);

export const audioStorageIdentity = pgTable(
  'audio_storage_identity',
  {
    singleton: integer().primaryKey().default(1),
    namespace: uuid().notNull().defaultRandom(),
    volumeId: uuid('volume_id'),
  },
  (table) => [check('audio_storage_singleton', sql`${table.singleton} = 1`)],
);

export const recordingSessions = pgTable(
  'recording_sessions',
  {
    id: uuid().defaultRandom().primaryKey(),
    participantId: uuid('participant_id').notNull(),
    consentId: uuid('consent_id').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    clockUncertaintyMs: bigint('clock_uncertainty_ms', {
      mode: 'number',
    }).notNull(),
    muteMode: text('mute_mode', { enum: ['default', 'strict'] }).notNull(),
    expectedChunkCount: bigint('expected_chunk_count', { mode: 'number' }),
    captureGaps: jsonb('capture_gaps')
      .$type<CaptureGap[]>()
      .notNull()
      .default([]),
    clockSamples: jsonb('clock_samples')
      .$type<RecordingClockSample[]>()
      .notNull()
      .default([]),
    status: text({ enum: ['open', 'finalized', 'quarantined'] })
      .notNull()
      .default('open'),
  },
  (table) => [
    foreignKey({
      name: 'recording_sessions_consent_participant_fk',
      columns: [table.consentId, table.participantId],
      foreignColumns: [consentRecords.id, consentRecords.participantId],
    }),
    index('recording_sessions_participant_idx').on(table.participantId),
    uniqueIndex('recording_sessions_one_open')
      .on(table.participantId)
      .where(sql`${table.status} = 'open'`),
    check(
      'recording_sessions_uncertainty_range',
      sql`${table.clockUncertaintyMs} BETWEEN 0 AND 9007199254740991`,
    ),
    check(
      'recording_sessions_status_valid',
      sql`${table.status} IN ('open', 'finalized', 'quarantined')`,
    ),
    check(
      'recording_sessions_manifest_valid',
      sql`(${table.status} <> 'finalized' OR ${table.expectedChunkCount} IS NOT NULL)
        AND (${table.status} <> 'open' OR ${table.expectedChunkCount} IS NULL)
        AND (${table.expectedChunkCount} IS NULL OR ${table.expectedChunkCount} BETWEEN 0 AND 9007199254740991)`,
    ),
    check(
      'recording_sessions_mute_mode_valid',
      sql`${table.muteMode} IN ('default', 'strict')`,
    ),
  ],
);

export const audioChunks = pgTable(
  'audio_chunks',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => recordingSessions.id),
    sequence: bigint({ mode: 'number' }).notNull(),
    startOffsetMs: bigint('start_offset_ms', { mode: 'number' }).notNull(),
    durationMs: integer('duration_ms').notNull(),
    byteLength: integer('byte_length').notNull(),
    sha256: text().notNull(),
    storageKey: uuid('storage_key').notNull().unique(),
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.sequence] }),
    check(
      'audio_chunks_sequence_range',
      sql`${table.sequence} BETWEEN 0 AND 9007199254740991`,
    ),
    check(
      'audio_chunks_offset_range',
      sql`${table.startOffsetMs} BETWEEN 0 AND 9007199254740991 - ${table.durationMs}`,
    ),
    check(
      'audio_chunks_duration_range',
      sql`${table.durationMs} BETWEEN 1 AND 30000`,
    ),
    check(
      'audio_chunks_byte_length_range',
      sql`${table.byteLength} BETWEEN 1 AND 2097152`,
    ),
    check('audio_chunks_sha256_valid', sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const processingJobs = pgTable(
  'processing_jobs',
  {
    id: uuid().defaultRandom().primaryKey(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id),
    speechSettings: jsonb('speech_settings')
      .$type<Pick<ProjectAiSettings, 'speechLanguage' | 'vocabulary'>>()
      .notNull(),
    status: text().$type<ProcessingJob['status']>().notNull().default('queued'),
    stage: text().$type<ProcessingStage>().notNull().default('preparing'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    availableAt: timestamp('available_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    progressPercent: smallint('progress_percent').notNull().default(0),
    attempt: smallint().notNull().default(0),
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    failure: jsonb().$type<NonNullable<ProcessingJob['failure']>>(),
  },
  (table) => [
    unique('processing_jobs_one_initial_job').on(table.meetingId),
    index('processing_jobs_dispatch_idx')
      .on(table.stage, table.availableAt, table.id)
      .where(sql`${table.status} = 'queued'`),
    index('processing_jobs_expired_idx')
      .on(table.stage, table.leaseUntil)
      .where(sql`${table.leaseUntil} IS NOT NULL`),
    check(
      'processing_jobs_stage_valid',
      sql`${table.stage} IN ('preparing', 'transcribing', 'synchronizing', 'extracting', 'summarizing', 'validating')`,
    ),
    check(
      'processing_jobs_state_valid',
      sql`${table.progressPercent} BETWEEN 0 AND 100 AND ${table.attempt} >= 0
        AND (${table.status} IN ('queued', 'succeeded', 'failed', 'cancelled') OR ${table.status} = ${table.stage})
        AND ((${table.status} = ${table.stage}) = (${table.leaseToken} IS NOT NULL))
        AND ((${table.leaseToken} IS NULL) = (${table.leaseUntil} IS NULL))
        AND ((${table.status} = 'succeeded') = (${table.progressPercent} = 100))
        AND ((${table.status} = 'failed') = (${table.failure} IS NOT NULL))`,
    ),
  ],
);

export const jobInputs = pgTable(
  'job_inputs',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => processingJobs.id),
    sessionId: uuid('session_id').notNull(),
    sequence: bigint({ mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.sessionId, table.sequence] }),
    index('job_inputs_session_idx').on(table.sessionId),
    foreignKey({
      name: 'job_inputs_audio_chunk_fk',
      columns: [table.sessionId, table.sequence],
      foreignColumns: [audioChunks.sessionId, audioChunks.sequence],
    }),
  ],
);

export const processingCheckpoints = pgTable(
  'processing_checkpoints',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => processingJobs.id),
    stage: text().$type<ProcessingStage>().notNull(),
    key: text().notNull(),
    payload: jsonb().$type<NonNullable<JsonValue>>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.jobId, table.stage, table.key] })],
);
