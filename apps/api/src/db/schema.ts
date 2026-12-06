import { sql } from 'drizzle-orm';
import {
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
