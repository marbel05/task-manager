# ADR 0002: Local SQLite and Hosted PostgreSQL

- Status: Accepted (supersedes the SQLite-only decision)

## Context

The original coursework application used synchronous SQLite for a simple local single-process workflow. Hosted blue-green deployments must run two application versions concurrently against one durable database. Sharing a local SQLite file between independently deployed containers is unsafe and cannot provide the required multi-instance concurrency and failover model.

## Decision

- Local development defaults to `better-sqlite3` at `data/tasks.db`; `DATABASE_PATH` may override it. Existing local workflows and isolated SQLite tests remain supported.
- When `DATABASE_URL` is set, the application uses PostgreSQL through `pg`. Staging and production must use managed PostgreSQL with backups, TLS, and separate databases/roles.
- The repository boundary selects the adapter; controllers and services do not execute SQL. Services/controllers support both synchronous local SQLite results and asynchronous PostgreSQL results.
- PostgreSQL structural changes are applied from `src/config/migrations/postgres/structural/` at startup and recorded in `schema_migrations`. Data transformations are stored separately in `src/config/migrations/postgres/data/`, run explicitly, and recorded in `data_migrations`. Both runners use checksums, transactions, and separate advisory locks.
- Seed data is a separate explicit command (`npm run seed`) and inserts nothing unless `SEED_DEMO_DATA=true`. Concurrent index creation runs separately (`npm run db:indexes`) using `CREATE INDEX CONCURRENTLY`, never in startup transactions.
- Schema evolution follows expand-contract so both blue and green versions remain compatible during the traffic switch and rollback window.

## Consequences

Local development remains zero-service by default. Hosted environments require PostgreSQL credentials and the `pg` dependency. The hosted data layer is asynchronous and needs PostgreSQL-backed CI checks. The former SQLite-specific lock retry policy applies only to local SQLite.
