# ADR 011 · PostgreSQL persistence and migrations

**Status** Accepted for Task 2.1 on 2026-12-05. The task authorizes selecting the persistence tools and applying the first migration.

## Decision

Use Drizzle ORM with the node-postgres driver in the Fastify API. Use Drizzle Kit as a development dependency to generate SQL and metadata from the TypeScript schema. Commit the SQL, journal and schema snapshots together. Review and apply those migrations with the explicit migration command. Apply changes to existing databases through new migrations.

The API owns one lazy connection pool per Fastify instance when `DATABASE_URL` is configured. Fastify closes the pool during shutdown. An omitted URL supports the existing health-only setup. The installed PostgreSQL driver validates connection settings before startup, and configuration errors use a sanitized message. The health endpoint continues to report process liveness independently of the database.

The migration command uses a dedicated PostgreSQL connection. It sets a five-second lock timeout on the connected session before acquiring the advisory lock, taking precedence over startup options in `DATABASE_URL`. The lock serializes migration runs in the same database. Drizzle records applied migrations in its database journal and performs pending changes transactionally. The initial migration adds only `users`, the durable identity storage needed by Task 2.2. Use verified migration tests on disposable PostgreSQL 17 databases. [Database design](../architecture/DATABASE_DESIGN.md) and [development instructions](../development/README.md#postgresql-and-migrations)

## Alternatives and trade-offs

Raw node-postgres with hand-maintained SQL would require the team to maintain its own schema types and migration bookkeeping. Drizzle keeps schema declarations in strict TypeScript and leaves generated PostgreSQL SQL available for review. Drizzle Kit stays outside the API runtime. A scoped development dependency override uses the esbuild version already in the workspace rather than the outdated version in the Kit loader. [Drizzle PostgreSQL driver support](https://orm.drizzle.team/docs/get-started-postgresql) and [node-postgres pool API](https://node-postgres.com/apis/pool)

Production database roles, backup and restore procedures, and later domain tables are separate work. Migration success establishes schema availability. Application readiness and registration remain separate acceptance conditions.
