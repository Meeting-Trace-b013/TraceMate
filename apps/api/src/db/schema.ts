import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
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
