import { sql } from 'drizzle-orm';
import { check, pgTable, text, uuid } from 'drizzle-orm/pg-core';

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
