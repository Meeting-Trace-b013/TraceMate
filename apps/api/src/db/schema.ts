import type {
  CaptureGap,
  ExtractedItem,
  ExtractionTypeKey,
  ItemOriginal,
  ItemTitles,
  ItemWarning,
  JsonValue,
  MissingAudioInterval,
  ProcessingPartialInput,
  RecordingClockSample,
  Review,
  ReviewStatus,
  SequenceRange,
  Task,
  TaskChangeSet,
  TaskPriority,
} from '@tracemate/contracts';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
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

export const summaryLanguageTags = ['ar', 'en'] as const;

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

/** What an account chose for itself (ADR 041). No row until it first chooses. */
export const userPreferences = pgTable(
  'user_preferences',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The language this person reads meeting summaries in. */
    summaryLanguage: text('summary_language', {
      enum: summaryLanguageTags,
    }).notNull(),
  },
  (table) => [
    check(
      'user_preferences_summary_language_valid',
      sql`${table.summaryLanguage} IN ('ar', 'en')`,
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
    legacyOwnerId: uuid('legacy_owner_id'),
    speechLanguage: text('speech_language').notNull().default('arabic'),
    summaryLanguage: text('summary_language')
      .notNull()
      .default('meeting_language'),
    vocabulary: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * When the Leader archived the project (FEAT-11, ADR 043). An archived
     * project keeps its history, is read-only and is shown only to its Leader.
     */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedBy: uuid('archived_by').references(() => users.id),
  },
  (table) => [
    check(
      'projects_archive_valid',
      sql`(${table.archivedAt} IS NULL) = (${table.archivedBy} IS NULL)`,
    ),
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
    roleKey: text('role_key').notNull().default('member'),
    canReview: boolean('can_review').notNull().default(false),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    joinedAt: timestamp('joined_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    check(
      'project_members_role_valid',
      sql`${table.roleKey} IN ('leader', 'co_leader', 'member')`,
    ),
    check(
      'project_members_removed_role',
      sql`${table.removedAt} IS NULL OR ${table.roleKey} = 'member'`,
    ),
    index('project_members_user_id_project_id_idx').on(
      table.userId,
      table.projectId,
    ),
    uniqueIndex('project_members_one_leader_idx')
      .on(table.projectId)
      .where(sql`${table.roleKey} = 'leader'`),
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
    hostUserId: uuid('host_user_id').notNull(),
    recordingStartedAt: timestamp('recording_started_at', {
      withTimezone: true,
    }),
    title: text().notNull(),
    status: text({ enum: ['scheduled', 'in_progress', 'ended'] })
      .notNull()
      .default('scheduled'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: 'meetings_host_project_member_fk',
      columns: [table.projectId, table.hostUserId],
      foreignColumns: [projectMembers.projectId, projectMembers.userId],
    }),
    index('meetings_project_host_idx').on(table.projectId, table.hostUserId),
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

export const meetingRecordingWindows = pgTable(
  'meeting_recording_windows',
  {
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.meetingId, table.startedAt] }),
    uniqueIndex('meeting_recording_windows_one_open_idx')
      .on(table.meetingId)
      .where(sql`${table.stoppedAt} IS NULL`),
    check(
      'meeting_recording_windows_order',
      sql`${table.stoppedAt} >= ${table.startedAt}`,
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
    /**
     * The participant's own desktop's latest microphone readiness report
     * (FR-039): OS permission and device presence only, never a device name.
     * Older than `microphoneStaleAfterMs` it reads as unknown.
     */
    microphoneState: text('microphone_state', {
      enum: ['ready', 'no_permission', 'no_device'],
    }),
    microphoneReportedAt: timestamp('microphone_reported_at', {
      withTimezone: true,
    }),
    /**
     * When the participant's own desktop confirmed, after the meeting, that it
     * captured no audio (ADR 030, "Participants with no recorded audio"). It
     * counts only while the participant has no recording session.
     */
    noAudioConfirmedAt: timestamp('no_audio_confirmed_at', {
      withTimezone: true,
    }),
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
    check(
      'participants_microphone_valid',
      sql`
      (${table.microphoneState} IS NULL AND ${table.microphoneReportedAt} IS NULL)
      OR (${table.microphoneState} IN ('ready', 'no_permission', 'no_device') AND ${table.microphoneReportedAt} IS NOT NULL)
    `,
    ),
  ],
);

/**
 * When someone was in a live meeting (FEAT-09): one row from each join to
 * the matching leave. `participants.joined_at` stays the first join. A row
 * is open while the person is present; at most one is open per attendance.
 * It closes when they leave, when no TraceMate of theirs reports for
 * `appStaleAfterMs` (disconnected), or when the meeting ends.
 */
export const attendanceIntervals = pgTable(
  'attendance_intervals',
  {
    id: uuid().defaultRandom().primaryKey(),
    participantId: uuid('participant_id')
      .notNull()
      .references(() => participants.id),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull(),
    leftAt: timestamp('left_at', { withTimezone: true }),
    leaveReason: text('leave_reason', {
      enum: ['left', 'disconnected', 'meeting_ended'],
    }),
  },
  (table) => [
    uniqueIndex('attendance_intervals_one_open_idx')
      .on(table.participantId)
      .where(sql`${table.leftAt} IS NULL`),
    index('attendance_intervals_participant_idx').on(
      table.participantId,
      table.joinedAt,
    ),
    check(
      'attendance_intervals_closed_valid',
      sql`(${table.leftAt} IS NULL AND ${table.leaveReason} IS NULL)
        OR (${table.leftAt} >= ${table.joinedAt}
          AND ${table.leaveReason} IN ('left', 'disconnected', 'meeting_ended'))`,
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
    /**
     * Who caused the record (ADR 037). `participant` for a decision made in the
     * meeting, `account` for one the server copied from the account's consent.
     */
    source: text({ enum: ['participant', 'account'] })
      .notNull()
      .default('participant'),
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
    check(
      'consent_records_source_valid',
      sql`${table.source} IN ('participant', 'account')`,
    ),
  ],
);

/**
 * The Terms of Service and Privacy Policy, one immutable row per version
 * (ADR 037, FEAT-01). The recording consent text is a `consent_notices` row.
 */
export const policyDocuments = pgTable(
  'policy_documents',
  {
    kind: text({ enum: ['terms', 'privacy'] }).notNull(),
    version: text().notNull(),
    text: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.version] }),
    check(
      'policy_documents_kind_valid',
      sql`${table.kind} IN ('terms', 'privacy')`,
    ),
    check(
      'policy_documents_text_nonempty',
      sql`char_length(${table.text}) > 0`,
    ),
  ],
);

/** An account's acceptance of one document version. Append-only. */
export const policyAcceptances = pgTable(
  'policy_acceptances',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    kind: text({ enum: ['terms', 'privacy'] }).notNull(),
    version: text().notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [
    foreignKey({
      columns: [table.kind, table.version],
      foreignColumns: [policyDocuments.kind, policyDocuments.version],
      name: 'policy_acceptances_document_fk',
    }),
    unique('policy_acceptances_user_document_unique').on(
      table.userId,
      table.kind,
      table.version,
    ),
  ],
);

/**
 * An account's recording consent history (ADR 037). Append-only. The latest
 * event is the current answer. `declined` records "no" to the sign-in prompt so
 * the account is not asked again until the notice changes.
 */
export const accountConsents = pgTable(
  'account_consents',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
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
    unique('account_consents_user_event_unique').on(
      table.userId,
      table.eventNumber,
    ),
    check('account_consents_event_positive', sql`${table.eventNumber} > 0`),
    check(
      'account_consents_decision_valid',
      sql`${table.decision} IN ('granted', 'declined', 'withdrawn')`,
    ),
  ],
);

/**
 * Each running, signed-in TraceMate of an account (FEAT-08). A device ID is a
 * random value its app picks at launch, so a row identifies one run of the
 * app, not a computer. Only "online or not" is derived, and nothing here is
 * ever returned. Signing out removes that run's row only.
 */
export const appPresence = pgTable(
  'app_presence',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id').notNull(),
    seenAt: timestamp('seen_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.deviceId] })],
);

/**
 * The latest recorder presence report for each participant (Task 3.3, ADR 028).
 * One row, replaced by each newer report. `no_signal` is never stored: the API
 * derives it from `last_heartbeat_at` when it reads the row. Nothing here
 * affects recording sessions, manifests or upload coverage (ADR 005).
 */

export const recorderPresence = pgTable(
  'recorder_presence',
  {
    participantId: uuid('participant_id')
      .primaryKey()
      .references(() => participants.id),
    status: text({ enum: ['idle', 'recording', 'paused'] }).notNull(),
    pauseReason: text('pause_reason', {
      enum: [
        'mute_detected',
        'mute_unavailable',
        'manual',
        'device_interrupted',
        'permission_lost',
      ],
    }),
    muteMode: text('mute_mode', { enum: ['default', 'strict'] }).notNull(),
    chunksSaved: bigint('chunks_saved', { mode: 'number' }).notNull(),
    chunksUploaded: bigint('chunks_uploaded', { mode: 'number' }).notNull(),
    chunksWaiting: bigint('chunks_waiting', { mode: 'number' }).notNull(),
    lastHeartbeatAt: timestamp('last_heartbeat_at', {
      withTimezone: true,
    }).notNull(),
  },
  (table) => [
    check(
      'recorder_presence_status_valid',
      sql`${table.status} IN ('idle', 'recording', 'paused')`,
    ),
    check(
      'recorder_presence_pause_reason_valid',
      sql`${table.pauseReason} IS NULL OR ${table.pauseReason} IN ('mute_detected', 'mute_unavailable', 'manual', 'device_interrupted', 'permission_lost')`,
    ),
    // A paused recorder always says why, and only a paused recorder does.
    check(
      'recorder_presence_paused_has_reason',
      sql`(${table.status} = 'paused') = (${table.pauseReason} IS NOT NULL)`,
    ),
    check(
      'recorder_presence_mute_mode_valid',
      sql`${table.muteMode} IN ('default', 'strict')`,
    ),
    check(
      'recorder_presence_counts_range',
      sql`${table.chunksSaved} BETWEEN 0 AND 9007199254740991
        AND ${table.chunksUploaded} BETWEEN 0 AND 9007199254740991
        AND ${table.chunksWaiting} BETWEEN 0 AND 9007199254740991`,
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
    status: text({ enum: ['open', 'finalized', 'quarantined'] })
      .notNull()
      .default('open'),
    // Sealed manifest (ADR 005). All three stay empty until the participant seals.
    expectedChunkCount: bigint('expected_chunk_count', { mode: 'number' }),
    captureGaps: jsonb('capture_gaps')
      .$type<CaptureGap[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    clockSamples: jsonb('clock_samples')
      .$type<RecordingClockSample[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /**
     * The participant's earlier session in this meeting, when this one was
     * opened under a later grant (ADR 037). The time between is a consent gap.
     */
    continuesSessionId: uuid('continues_session_id'),
  },
  (table) => [
    foreignKey({
      name: 'recording_sessions_consent_participant_fk',
      columns: [table.consentId, table.participantId],
      foreignColumns: [consentRecords.id, consentRecords.participantId],
    }),
    unique('recording_sessions_id_participant_unique').on(
      table.id,
      table.participantId,
    ),
    // A link stays inside one participant's attendance, so inside one meeting.
    foreignKey({
      name: 'recording_sessions_continues_fk',
      columns: [table.continuesSessionId, table.participantId],
      foreignColumns: [table.id, table.participantId],
    }),
    check(
      'recording_sessions_continues_other',
      sql`${table.continuesSessionId} IS NULL OR ${table.continuesSessionId} <> ${table.id}`,
    ),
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
    // A finalized session has a count and an open one has none. A session
    // quarantined after sealing keeps its count.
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

const activeJobStatuses = [
  'queued',
  'preparing',
  'transcribing',
  'synchronizing',
  'extracting',
  'summarizing',
  'validating',
] as const;
const jobStatuses = [
  ...activeJobStatuses,
  'succeeded',
  'failed',
  'cancelled',
] as const;
const rerunModes = [
  'resume_from_checkpoint',
  'from_start',
  'analysis_only',
  'include_late_audio',
] as const;
const jobStages = [
  'preparing',
  'transcribing',
  'synchronizing',
  'extracting',
  'summarizing',
  'validating',
] as const;

/**
 * One processing run over a frozen set of chunks (Task 3.2, ADR 030). The
 * table is the queue and the only job state. `internal_withdrawals` records who
 * withdrew after the freeze and is never part of a response.
 */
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
    status: text({ enum: jobStatuses }).notNull().default('queued'),
    inputCoverage: text('input_coverage', { enum: ['complete', 'partial'] })
      .notNull()
      .default('complete'),
    omissions: jsonb()
      .$type<
        {
          participantId: string;
          sessionId: string | null;
          reason: string;
        }[]
      >()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /**
     * Sessions processed with the chunks they had, as the leader chose
     * (FIX-04). Written with the job and never changed (migration 0013).
     */
    partialInputs: jsonb('partial_inputs')
      .$type<ProcessingPartialInput[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    progressPercent: smallint('progress_percent').default(0),
    currentStage: text('current_stage', { enum: jobStages }),
    stageCheckpoints: jsonb('stage_checkpoints')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    attemptCount: integer('attempt_count').notNull().default(0),
    leaseOwner: text('lease_owner'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    errorStage: text('error_stage', { enum: jobStages }),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    internalWithdrawals: jsonb('internal_withdrawals')
      .$type<{ participantId: string; at: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /**
     * The fencing token. Every claim increments it, so a worker that lost its
     * lease cannot write even if the same worker name claims the job again.
     */
    leaseEpoch: bigint('lease_epoch', { mode: 'number' }).notNull().default(0),
    /** A rerun is a new row. These three columns link it to the job it replaced. */
    previousJobId: uuid('previous_job_id').references(
      (): AnyPgColumn => processingJobs.id,
    ),
    rerunMode: text('rerun_mode', { enum: rerunModes }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    /**
     * Set once when the job's transcript is complete (results ADR 033). Before
     * the seal the transcript rows are staging and never readable; after it
     * they are fixed. The count is the number of stored lines at the seal.
     */
    transcriptSealedAt: timestamp('transcript_sealed_at', {
      withTimezone: true,
    }),
    transcriptLineCount: integer('transcript_line_count'),
    /**
     * Set once when the extracting stage completes (ADR 035, E3). Before it the
     * job's published items are staging, replaced whole by a worker retry and
     * hidden from review. After it they are fixed and reviewable.
     */
    itemsSealedAt: timestamp('items_sealed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [
    // One non-terminal job per meeting. A rerun starts after the last one ends.
    uniqueIndex('processing_jobs_one_active_per_meeting')
      .on(table.meetingId)
      .where(sql`${table.status} NOT IN ('succeeded', 'failed', 'cancelled')`),
    // A job is rerun at most once, so two racing reruns cannot both succeed.
    uniqueIndex('processing_jobs_one_rerun_per_job')
      .on(table.previousJobId)
      .where(sql`${table.previousJobId} IS NOT NULL`),
    index('processing_jobs_status_lease_idx').on(
      table.status,
      table.leaseUntil,
    ),
    index('processing_jobs_meeting_created_idx').on(
      table.meetingId,
      table.createdAt,
      table.id,
    ),
    check(
      'processing_jobs_status_valid',
      sql`${table.status} IN ('queued', 'preparing', 'transcribing', 'synchronizing', 'extracting', 'summarizing', 'validating', 'succeeded', 'failed', 'cancelled')`,
    ),
    check(
      'processing_jobs_coverage_valid',
      sql`${table.inputCoverage} IN ('complete', 'partial')`,
    ),
    check(
      'processing_jobs_stage_valid',
      sql`${table.currentStage} IS NULL OR ${table.currentStage} IN ('preparing', 'transcribing', 'synchronizing', 'extracting', 'summarizing', 'validating')`,
    ),
    // A running job is always at the stage its status names.
    check(
      'processing_jobs_stage_matches_status',
      sql`${table.status} NOT IN ('preparing', 'transcribing', 'synchronizing', 'extracting', 'summarizing', 'validating')
        OR ${table.currentStage} IS NOT DISTINCT FROM ${table.status}`,
    ),
    check(
      'processing_jobs_progress_range',
      sql`${table.progressPercent} IS NULL OR ${table.progressPercent} BETWEEN 0 AND 100`,
    ),
    check('processing_jobs_attempts_range', sql`${table.attemptCount} >= 0`),
    check(
      'processing_jobs_lease_pair',
      sql`(${table.leaseOwner} IS NULL) = (${table.leaseUntil} IS NULL)`,
    ),
    // The error is a stage, a bounded code and a bounded message, all or none.
    check(
      'processing_jobs_error_valid',
      sql`(${table.status} = 'failed') = (${table.errorCode} IS NOT NULL)
        AND (${table.errorCode} IS NULL) = (${table.errorStage} IS NULL)
        AND (${table.errorCode} IS NULL) = (${table.errorMessage} IS NULL)
        AND (${table.errorCode} IS NULL OR (${table.errorCode} ~ '^[a-z][a-z0-9_]{0,63}$'
          AND char_length(${table.errorMessage}) BETWEEN 1 AND 500))`,
    ),
    check('processing_jobs_epoch_range', sql`${table.leaseEpoch} >= 0`),
    check(
      'processing_jobs_rerun_valid',
      sql`(${table.previousJobId} IS NULL) = (${table.rerunMode} IS NULL)
        AND (${table.rerunMode} IS NULL OR ${table.rerunMode} IN ('resume_from_checkpoint', 'from_start', 'analysis_only', 'include_late_audio'))`,
    ),
    // A job with partial sessions reports partial coverage (FIX-04).
    check(
      'processing_jobs_partial_inputs_valid',
      sql`jsonb_typeof(${table.partialInputs}) = 'array'
        AND (jsonb_array_length(${table.partialInputs}) = 0 OR ${table.inputCoverage} = 'partial')`,
    ),
    // Only a finished job is superseded.
    check(
      'processing_jobs_superseded_valid',
      sql`${table.supersededAt} IS NULL OR ${table.status} IN ('succeeded', 'failed', 'cancelled')`,
    ),
    check(
      'processing_jobs_checkpoints_size',
      sql`pg_column_size(${table.stageCheckpoints}) <= 1048576`,
    ),
    check(
      'processing_jobs_transcript_seal_valid',
      sql`(${table.transcriptSealedAt} IS NULL) = (${table.transcriptLineCount} IS NULL)
        AND (${table.transcriptLineCount} IS NULL OR ${table.transcriptLineCount} >= 0)`,
    ),
  ],
);

/** The frozen timing of one recording session in a job. Immutable. */
export const jobInputSessions = pgTable(
  'job_input_sessions',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => processingJobs.id),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => recordingSessions.id),
    participantId: uuid('participant_id')
      .notNull()
      .references(() => participants.id),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    clockUncertaintyMs: bigint('clock_uncertainty_ms', {
      mode: 'number',
    }).notNull(),
    /** Null only for a session processed before it was sealed (FIX-04). */
    expectedChunkCount: bigint('expected_chunk_count', {
      mode: 'number',
    }),
    captureGaps: jsonb('capture_gaps').$type<CaptureGap[]>().notNull(),
    clockSamples: jsonb('clock_samples')
      .$type<RecordingClockSample[]>()
      .notNull(),
    /**
     * What the job does not have of this session (FIX-04): the sequence
     * ranges, and the stretches of the session's own timeline they cover.
     * Empty for a complete session.
     */
    missingSequenceRanges: jsonb('missing_sequence_ranges')
      .$type<SequenceRange[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    missingIntervals: jsonb('missing_intervals')
      .$type<MissingAudioInterval[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.sessionId] }),
    index('job_input_sessions_session_idx').on(table.sessionId),
  ],
);

/** One frozen chunk of a job. Immutable, with its offset and duration copied. */
export const jobInputs = pgTable(
  'job_inputs',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => processingJobs.id),
    sessionId: uuid('session_id').notNull(),
    sequence: bigint({ mode: 'number' }).notNull(),
    startOffsetMs: bigint('start_offset_ms', { mode: 'number' }).notNull(),
    durationMs: integer('duration_ms').notNull(),
    byteLength: integer('byte_length').notNull(),
    sha256: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.sessionId, table.sequence] }),
    foreignKey({
      name: 'job_inputs_audio_chunk_fk',
      columns: [table.sessionId, table.sequence],
      foreignColumns: [audioChunks.sessionId, audioChunks.sequence],
    }),
    foreignKey({
      name: 'job_inputs_job_session_fk',
      columns: [table.jobId, table.sessionId],
      foreignColumns: [jobInputSessions.jobId, jobInputSessions.sessionId],
    }),
    index('job_inputs_session_idx').on(table.sessionId),
  ],
);

/** The timeline guard flags of the speech worker (FR-027, ADR 009). */
export const transcriptQualityFlags = [
  'echo',
  'possible_echo',
  'repeat',
  'implausible_rate',
  'overlap',
] as const;
export type TranscriptQualityFlag = (typeof transcriptQualityFlags)[number];

/**
 * One line of a job's meeting timeline (migration 0009, extended by 0010; ADR
 * 033). The participant is the frozen input session's, never the worker's.
 * `start_ms` and `end_ms` are on the meeting timeline; `media_start_ms` and
 * `media_end_ms` are the position in the session's own audio, which ties the
 * line to the chunks it came from. A line with `duplicate_of_line` is a
 * suppressed echo or repeat, kept for review and never a normal line.
 * `published_epoch` is the fencing token of the claim that wrote the line, and
 * `source_segment_id` the line a rerun copied it from.
 */
export const transcriptSegments = pgTable(
  'transcript_segments',
  {
    id: uuid().defaultRandom().primaryKey(),
    jobId: uuid('job_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    lineNumber: integer('line_number').notNull(),
    startMs: bigint('start_ms', { mode: 'number' }).notNull(),
    endMs: bigint('end_ms', { mode: 'number' }).notNull(),
    clockUncertaintyMs: bigint('clock_uncertainty_ms', {
      mode: 'number',
    }).notNull(),
    mediaStartMs: bigint('media_start_ms', { mode: 'number' }),
    mediaEndMs: bigint('media_end_ms', { mode: 'number' }),
    speakerName: text('speaker_name').notNull(),
    languageTag: text('language_tag'),
    originalText: text('original_text').notNull(),
    text: text().notNull(),
    revision: bigint({ mode: 'number' }).notNull().default(1),
    qualityFlags: text('quality_flags')
      .array()
      .$type<TranscriptQualityFlag[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    duplicateOfLine: integer('duplicate_of_line'),
    publishedEpoch: bigint('published_epoch', { mode: 'number' }),
    sourceSegmentId: uuid('source_segment_id').references(
      (): AnyPgColumn => transcriptSegments.id,
    ),
  },
  (table) => [
    unique('transcript_segments_job_id_id_key').on(table.jobId, table.id),
    unique('transcript_segments_job_line_key').on(
      table.jobId,
      table.lineNumber,
    ),
    foreignKey({
      name: 'transcript_segments_job_session_fk',
      columns: [table.jobId, table.sessionId],
      foreignColumns: [jobInputSessions.jobId, jobInputSessions.sessionId],
    }),
    check(
      'transcript_segments_timing_valid',
      sql`${table.startMs} >= 0 AND ${table.endMs} > ${table.startMs} AND ${table.endMs} <= 9007199254740991`,
    ),
    check(
      'transcript_segments_revision_valid',
      sql`${table.revision} BETWEEN 1 AND 9007199254740991`,
    ),
    check('transcript_segments_line_valid', sql`${table.lineNumber} >= 1`),
    check(
      'transcript_segments_uncertainty_valid',
      sql`${table.clockUncertaintyMs} BETWEEN 0 AND 9007199254740991`,
    ),
    check(
      'transcript_segments_media_valid',
      sql`(${table.mediaStartMs} IS NULL) = (${table.mediaEndMs} IS NULL)
        AND (${table.mediaStartMs} IS NULL OR (${table.mediaStartMs} >= 0
          AND ${table.mediaEndMs} > ${table.mediaStartMs} AND ${table.mediaEndMs} <= 9007199254740991))`,
    ),
    check(
      'transcript_segments_flags_valid',
      sql`${table.qualityFlags} <@ ARRAY['echo', 'possible_echo', 'repeat', 'implausible_rate', 'overlap']::text[]`,
    ),
    // Only an echo or a repeat is suppressed, and never as a copy of itself.
    check(
      'transcript_segments_duplicate_valid',
      sql`${table.duplicateOfLine} IS NULL OR (${table.duplicateOfLine} >= 1
        AND ${table.duplicateOfLine} <> ${table.lineNumber}
        AND ${table.qualityFlags} && ARRAY['echo', 'repeat']::text[])`,
    ),
    // A line is written by one worker claim, or copied by a rerun, not both.
    // A written line carries its source timing, so its eligibility can be shown.
    check(
      'transcript_segments_provenance_valid',
      sql`(${table.publishedEpoch} IS NULL OR ${table.sourceSegmentId} IS NULL)
        AND (${table.publishedEpoch} IS NULL OR (${table.publishedEpoch} >= 1 AND ${table.mediaStartMs} IS NOT NULL))`,
    ),
    index('transcript_segments_timeline_idx').on(
      table.jobId,
      table.startMs,
      table.id,
    ),
    index('transcript_segments_source_idx').on(table.sourceSegmentId),
  ],
);

/**
 * A job's meeting summary in one language (FR-017, FR-028; ADR 033, ADR 041).
 * A job has at most one per language, and `is_main` marks the one in the
 * meeting's main language. Staging until `sealed_at`, then fixed. Written by
 * one worker claim (`published_epoch`) or copied by a rerun (`source_job_id`).
 */
export const meetingSummaries = pgTable(
  'meeting_summaries',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => processingJobs.id),
    overview: text().notNull(),
    languageTag: text('language_tag', { enum: summaryLanguageTags }).notNull(),
    isMain: boolean('is_main').notNull().default(false),
    publishedEpoch: bigint('published_epoch', { mode: 'number' }),
    sourceJobId: uuid('source_job_id').references(() => processingJobs.id),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    sealedAt: timestamp('sealed_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.languageTag] }),
    uniqueIndex('meeting_summaries_one_main_idx')
      .on(table.jobId)
      .where(sql`${table.isMain}`),
    check(
      'meeting_summaries_language_valid',
      sql`${table.languageTag} IN ('ar', 'en')`,
    ),
    check(
      'meeting_summaries_provenance_valid',
      sql`(${table.publishedEpoch} IS NULL) <> (${table.sourceJobId} IS NULL)
        AND (${table.publishedEpoch} IS NULL OR ${table.publishedEpoch} >= 1)`,
    ),
  ],
);

export const summaryEntryKinds = ['topic', 'next_step'] as const;

/** A key topic (title and text) or a next step (text only), in order. */
export const summaryEntries = pgTable(
  'summary_entries',
  {
    jobId: uuid('job_id').notNull(),
    languageTag: text('language_tag', { enum: summaryLanguageTags }).notNull(),
    kind: text({ enum: summaryEntryKinds }).notNull(),
    position: integer().notNull(),
    title: text(),
    body: text().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.jobId, table.languageTag, table.kind, table.position],
    }),
    foreignKey({
      name: 'summary_entries_summary_fk',
      columns: [table.jobId, table.languageTag],
      foreignColumns: [meetingSummaries.jobId, meetingSummaries.languageTag],
    }),
    check(
      'summary_entries_kind_valid',
      sql`${table.kind} IN ('topic', 'next_step')`,
    ),
    check('summary_entries_position_valid', sql`${table.position} >= 1`),
    check(
      'summary_entries_text_valid',
      sql`(${table.kind} = 'topic' AND ${table.title} IS NOT NULL AND char_length(${table.title}) >= 1)
        OR (${table.kind} = 'next_step' AND ${table.title} IS NULL AND char_length(${table.body}) >= 1)`,
    ),
  ],
);

/** The transcript lines of the same job that support one summary entry. */
export const summaryEvidence = pgTable(
  'summary_evidence',
  {
    jobId: uuid('job_id').notNull(),
    languageTag: text('language_tag', { enum: summaryLanguageTags }).notNull(),
    kind: text({ enum: summaryEntryKinds }).notNull(),
    position: integer().notNull(),
    segmentId: uuid('segment_id').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'summary_evidence_pk',
      columns: [
        table.jobId,
        table.languageTag,
        table.kind,
        table.position,
        table.segmentId,
      ],
    }),
    foreignKey({
      name: 'summary_evidence_entry_fk',
      columns: [table.jobId, table.languageTag, table.kind, table.position],
      foreignColumns: [
        summaryEntries.jobId,
        summaryEntries.languageTag,
        summaryEntries.kind,
        summaryEntries.position,
      ],
    }),
    foreignKey({
      name: 'summary_evidence_job_segment_fk',
      columns: [table.jobId, table.segmentId],
      foreignColumns: [transcriptSegments.jobId, transcriptSegments.id],
    }),
    index('summary_evidence_segment_idx').on(table.jobId, table.segmentId),
  ],
);

/** Exactly an Arabic and an English text, one of which is the row's title. */
const titlesValid = (table: { title: AnyPgColumn; titles: AnyPgColumn }) =>
  sql`${table.titles} IS NULL OR (jsonb_typeof(${table.titles}) = 'object'
        AND ${table.titles} ?& ARRAY['ar', 'en'] AND ${table.titles} - 'ar' - 'en' = '{}'::jsonb
        AND jsonb_typeof(${table.titles} -> 'ar') = 'string' AND ${table.titles} ->> 'ar' <> ''
        AND jsonb_typeof(${table.titles} -> 'en') = 'string' AND ${table.titles} ->> 'en' <> ''
        AND ${table.title} IN (${table.titles} ->> 'ar', ${table.titles} ->> 'en'))`;

export const extractedItems = pgTable(
  'extracted_items',
  {
    id: uuid().defaultRandom().primaryKey(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => processingJobs.id),
    typeKey: text('type_key').$type<ExtractionTypeKey>().notNull(),
    title: text().notNull(),
    /** The title in Arabic and English (ADR 041). Null when there is only one. */
    titles: jsonb().$type<ItemTitles>(),
    details: jsonb().$type<Record<string, JsonValue>>().notNull(),
    original: jsonb().$type<ItemOriginal>().notNull(),
    warnings: text().array().$type<ItemWarning[]>().notNull(),
    reviewStatus: text('review_status')
      .$type<ReviewStatus>()
      .notNull()
      .default('pending'),
    revision: bigint({ mode: 'number' }).notNull().default(1),
    /**
     * The 1-based place in the worker's item list (ADR 035). Unique per job, so
     * a retry replaces rather than adds. Null on fixture rows from before 0012.
     */
    position: integer(),
    /** The fencing token of the claim that published the item. */
    publishedEpoch: bigint('published_epoch', { mode: 'number' }),
    /**
     * A suggested duplicate (ADR 035, E5 and E6): an open task of the same
     * project that this item seems to repeat. A reviewer decides at approval.
     */
    duplicateOfTaskId: uuid('duplicate_of_task_id').references(
      (): AnyPgColumn => tasks.id,
    ),
    /**
     * A suggested status change (FR-029): an open task of the same owner that
     * this progress item reports on, and the status the report implies. A
     * reviewer applies it or keeps the task as it is at approval.
     */
    progressOfTaskId: uuid('progress_of_task_id').references(
      (): AnyPgColumn => tasks.id,
    ),
    suggestedTaskStatus: text('suggested_task_status').$type<
      'in_progress' | 'blocked' | 'done'
    >(),
    /**
     * The pending item of the replaced job that a rerun copied (ADR 033).
     * Unique, so a suggestion is carried, and later decided, only once.
     */
    sourceItemId: uuid('source_item_id').references(
      (): AnyPgColumn => extractedItems.id,
    ),
  },
  (table) => [
    unique('extracted_items_job_id_id_key').on(table.jobId, table.id),
    unique('extracted_items_job_position_key').on(table.jobId, table.position),
    unique('extracted_items_source_item_key').on(table.sourceItemId),
    // An item is published by one worker claim, or copied by a rerun, not both.
    check(
      'extracted_items_publication_valid',
      sql`(${table.publishedEpoch} IS NULL OR ${table.sourceItemId} IS NULL)
        AND (${table.publishedEpoch} IS NULL OR (${table.position} IS NOT NULL AND ${table.publishedEpoch} >= 1))
        AND (${table.position} IS NULL OR (${table.position} >= 1
          AND (${table.publishedEpoch} IS NOT NULL OR ${table.sourceItemId} IS NOT NULL)))`,
    ),
    check('extracted_items_titles_valid', titlesValid(table)),
    check(
      'extracted_items_duplicate_valid',
      sql`${table.duplicateOfTaskId} IS NULL OR ${table.typeKey} = 'task'`,
    ),
    index('extracted_items_duplicate_idx').on(table.duplicateOfTaskId),
    check(
      'extracted_items_progress_valid',
      sql`(${table.progressOfTaskId} IS NULL) = (${table.suggestedTaskStatus} IS NULL)
        AND (${table.progressOfTaskId} IS NULL OR (${table.typeKey} = 'progress'
          AND ${table.suggestedTaskStatus} IN ('in_progress', 'blocked', 'done')))`,
    ),
    index('extracted_items_progress_idx').on(table.progressOfTaskId),
    check(
      'extracted_items_type_valid',
      sql`${table.typeKey} IN ('task', 'decision', 'agreement', 'problem', 'question', 'progress')`,
    ),
    check(
      'extracted_items_review_status_valid',
      sql`${table.reviewStatus} IN ('pending', 'approved', 'rejected')`,
    ),
    check(
      'extracted_items_revision_valid',
      sql`${table.revision} BETWEEN 1 AND 9007199254740991`,
    ),
    check(
      'extracted_items_warnings_valid',
      sql`${table.warnings} <@ ARRAY['missing_evidence', 'unclear_owner']::text[]`,
    ),
    index('extracted_items_queue_idx').on(
      table.jobId,
      table.reviewStatus,
      table.id,
    ),
  ],
);

export const itemEvidence = pgTable(
  'item_evidence',
  {
    itemId: uuid('item_id').notNull(),
    segmentId: uuid('segment_id').notNull(),
    jobId: uuid('job_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.segmentId] }),
    foreignKey({
      name: 'item_evidence_job_item_fk',
      columns: [table.jobId, table.itemId],
      foreignColumns: [extractedItems.jobId, extractedItems.id],
    }),
    foreignKey({
      name: 'item_evidence_job_segment_fk',
      columns: [table.jobId, table.segmentId],
      foreignColumns: [transcriptSegments.jobId, transcriptSegments.id],
    }),
    index('item_evidence_segment_idx').on(table.jobId, table.segmentId),
  ],
);

export const reviews = pgTable(
  'reviews',
  {
    id: uuid().defaultRandom().primaryKey(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => extractedItems.id),
    reviewerId: uuid('reviewer_id')
      .notNull()
      .references(() => users.id),
    action: text().$type<Review['action']>().notNull(),
    resultingRevision: bigint('resulting_revision', {
      mode: 'number',
    }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    reason: text(),
    snapshot: jsonb().$type<ExtractedItem>().notNull(),
  },
  (table) => [
    unique('reviews_item_revision_key').on(
      table.itemId,
      table.resultingRevision,
    ),
    check(
      'reviews_action_valid',
      sql`${table.action} IN ('edit', 'approve', 'reject')`,
    ),
    check(
      'reviews_revision_valid',
      sql`${table.resultingRevision} BETWEEN 2 AND 9007199254740991`,
    ),
  ],
);

export const tasks = pgTable(
  'tasks',
  {
    id: uuid().defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    sourceItemId: uuid('source_item_id')
      .unique()
      .references(() => extractedItems.id),
    sourceMeetingId: uuid('source_meeting_id').references(() => meetings.id),
    title: text().notNull(),
    /** Copied from the approved item (ADR 041), cleared when a person rewrites it. */
    titles: jsonb().$type<ItemTitles>(),
    description: text(),
    assigneeId: uuid('assignee_id'),
    dueAt: timestamp('due_at', { withTimezone: true }),
    priority: text().$type<TaskPriority>(),
    status: text().$type<Task['status']>().notNull().default('todo'),
    revision: bigint({ mode: 'number' }).notNull().default(1),
    /** When and by whom the task was made, by hand or by approval (FR-016). */
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    /** Null only on tasks from before migration 0021. */
    createdBy: uuid('created_by').references(() => users.id),
    /**
     * When the meeting this task was approved from was deleted (FR-048, ADR
     * 043). The task stays; its source item and meeting links are cleared.
     */
    sourceMeetingDeletedAt: timestamp('source_meeting_deleted_at', {
      withTimezone: true,
    }),
  },
  (table) => [
    foreignKey({
      name: 'tasks_project_assignee_fk',
      columns: [table.projectId, table.assigneeId],
      foreignColumns: [projectMembers.projectId, projectMembers.userId],
    }),
    check('tasks_titles_valid', titlesValid(table)),
    check(
      'tasks_priority_valid',
      sql`${table.priority} IS NULL OR ${table.priority} IN ('low', 'medium', 'high')`,
    ),
    check(
      'tasks_status_valid',
      sql`${table.status} IN ('todo', 'in_progress', 'blocked', 'done', 'cancelled')`,
    ),
    check(
      'tasks_revision_valid',
      sql`${table.revision} BETWEEN 1 AND 9007199254740991`,
    ),
    index('tasks_project_status_idx').on(
      table.projectId,
      table.status,
      table.id,
    ),
  ],
);

/**
 * Every approved item a task came from (ADR 035, E7). The first source is also
 * `tasks.source_item_id`; a duplicate linked at review adds a row here. Each
 * item keeps its own same-job evidence, so a task shows every meeting's.
 */
export const taskSourceItems = pgTable(
  'task_source_items',
  {
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id),
    itemId: uuid('item_id')
      .notNull()
      .unique()
      .references(() => extractedItems.id),
    linkedAt: timestamp('linked_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.itemId] })],
);

/**
 * Every change to a task, appended in the transaction that makes it (FR-030):
 * the actor, the time, an optional note and each field's old and new value.
 * Rows are never updated or deleted. Creation is the first row.
 */
export const taskChanges = pgTable(
  'task_changes',
  {
    id: uuid().defaultRandom().primaryKey(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    note: text(),
    changes: jsonb().$type<TaskChangeSet>().notNull(),
  },
  (table) => [
    index('task_changes_task_idx').on(table.taskId, table.recordedAt, table.id),
    check(
      'task_changes_changes_valid',
      sql`jsonb_typeof(${table.changes}) = 'object' AND ${table.changes} <> '{}'::jsonb`,
    ),
  ],
);

/** Durable in-app assignment record. Delivery and read routes belong to notifications. */
export const taskAssignmentNotifications = pgTable(
  'task_assignment_notifications',
  {
    id: uuid().defaultRandom().primaryKey(),
    taskId: uuid('task_id')
      .notNull()
      .unique()
      .references(() => tasks.id),
    recipientId: uuid('recipient_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (table) => [
    index('task_assignment_recipient_idx').on(
      table.recipientId,
      table.createdAt,
      table.id,
    ),
  ],
);

/**
 * One row per deletion a Leader made (FR-048, ADR 043). It holds no title,
 * name, audio or text: only what was deleted, by whom, when, and how many rows
 * of each table went with it. The project is not a foreign key, so the row
 * outlives a project deleted later.
 */
export const deletionLog = pgTable(
  'deletion_log',
  {
    id: uuid().defaultRandom().primaryKey(),
    kind: text({ enum: ['meeting', 'project'] }).notNull(),
    targetId: uuid('target_id').notNull(),
    projectId: uuid('project_id').notNull(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    rowCounts: jsonb('row_counts').$type<Record<string, number>>().notNull(),
  },
  (table) => [
    check(
      'deletion_log_kind_valid',
      sql`${table.kind} IN ('meeting', 'project')`,
    ),
    check(
      'deletion_log_row_counts_valid',
      sql`jsonb_typeof(${table.rowCounts}) = 'object'`,
    ),
    index('deletion_log_target_idx').on(table.targetId),
  ],
);

/**
 * The IDs a deletion removed, so a later request for one answers 410 Gone to
 * a member of its project or to the account it belonged to, instead of 404
 * (ADR 043). A desktop that learns its meeting is gone discards its own copy.
 */
export const deletedResources = pgTable(
  'deleted_resources',
  {
    id: uuid().primaryKey(),
    kind: text({
      enum: [
        'meeting',
        'participant',
        'recording_session',
        'processing_job',
        'extracted_item',
      ],
    }).notNull(),
    deletionId: uuid('deletion_id')
      .notNull()
      .references(() => deletionLog.id),
    meetingId: uuid('meeting_id').notNull(),
    projectId: uuid('project_id').notNull(),
    ownerUserId: uuid('owner_user_id'),
  },
  (table) => [
    check(
      'deleted_resources_kind_valid',
      sql`${table.kind} IN ('meeting', 'participant', 'recording_session', 'processing_job', 'extracted_item')`,
    ),
    index('deleted_resources_deletion_idx').on(table.deletionId),
  ],
);

/**
 * Audio files whose receipts a deletion removed (ADR 043). The API owns the
 * volume, so its purge loop removes each file, then the row. A failed removal
 * stays queued and is tried again.
 */
export const audioPurgeQueue = pgTable('audio_purge_queue', {
  storageKey: uuid('storage_key').primaryKey(),
  queuedAt: timestamp('queued_at', { withTimezone: true })
    .notNull()
    .default(sql`clock_timestamp()`),
  attempts: integer().notNull().default(0),
});

/**
 * Who was an active member of a project the Leader deleted (FEAT-11, ADR
 * 043). They get `410 project_deleted` for it, and `410 meeting_deleted` for
 * its meetings, instead of the 404 an outsider gets. It holds no names.
 */
export const deletedProjectMembers = pgTable(
  'deleted_project_members',
  {
    projectId: uuid('project_id').notNull(),
    userId: uuid('user_id').notNull(),
    deletionId: uuid('deletion_id')
      .notNull()
      .references(() => deletionLog.id),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index('deleted_project_members_user_idx').on(table.userId),
  ],
);
