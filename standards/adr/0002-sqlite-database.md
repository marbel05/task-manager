# ADR 0002: SQLite Database and Repository Boundary

- Status: Accepted

## Context

The lab needs durable local storage with a small schema and no separate database service.

## Decision

Use `better-sqlite3` with prepared SQL statements in `src/repositories/task.repository.js`. `src/config/database.js` opens the connection, enables foreign keys and applies idempotent `CREATE TABLE/INDEX IF NOT EXISTS` schema setup before the server listens. Startup verifies the connection with `SELECT 1`.

### Tables

- `tasks`: `id` integer primary key/autoincrement; `title` and `description` text; constrained `status` (`todo`, `in_progress`, `done`); nullable ISO deadline; created/updated timestamps.
- `idempotency_records`: `id`; trusted `user_id`; `idempotency_key`; SHA-256 `request_hash`; serialized `response_json`; `task_id`; `created_at`. Unique `(user_id, idempotency_key)` and indexes on `created_at` and `task_id`.

The idempotency table intentionally has no FK to tasks: deleting a task must not destroy the stored result of its original create operation. See `src/config/migrations/001-idempotency.sql` for the additive SQL. The schema is auto-applied at startup; there is no general version ledger yet.

### SQL and transactions

All runtime SQL is prepared and parameterized in the repository. Create/update/keyed-create transaction boundaries are documented in ADR 0005 and ADR 0006. Routes, controllers and services never import the DB driver or execute SQL.

## Alternatives Considered

- **ORM:** rejected; the schema and SQL are small and transparent.
- **Remote database:** rejected for the local single-process lab scope.
- **Unique title:** rejected; titles are not unique business identifiers.

## Consequences

- Easy local setup and deterministic tests with in-memory SQLite.
- Synchronous driver lock waits block the event loop.
- General schema evolution still needs a versioned migration mechanism if future migrations become more complex.
