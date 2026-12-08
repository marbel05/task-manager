# ADR 0011: Dependency Injection for the Task Repository Library

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decision makers:** Task Manager maintainers

## Context and problem statement

The extracted repository library must not construct concrete database implementations or depend on a specific database. The application already has a composition root and supports SQLite locally and PostgreSQL when `DATABASE_URL` is configured.

## Decision

`src/container.js` remains the composition root. It selects the adapter based on the injected database capability:

- SQLite database object -> `createSqliteTaskRepository({ db, logger })`;
- PostgreSQL pool -> `createPostgresTaskRepository({ db })`.

The composition root passes the selected adapter and the logger to `createTaskRepository({ adapter, logger })` in `packages/task-repository/src/index.js`. The library validates the required adapter methods, creates a stable facade and uses only the injected logger port. It does not import `src/config/database.js`, `better-sqlite3`, `pg`, or either concrete adapter.

Unit tests inject fake adapters and a fake logger. Existing integration tests continue to exercise the real SQLite adapter through the normal composition root. The PostgreSQL adapter remains wired through the same contract and is verified in the project's PostgreSQL CI job; no local PostgreSQL service was available for this audit.

## Consequences

- Concrete infrastructure selection occurs in one composition root.
- Tests can substitute adapters without changing application code.
- The library's public dependencies are explicit and typed.
- SQLite retry behavior and PostgreSQL connection/transaction behavior remain adapter-owned.
- The old `createTaskRepository({ db, logger, retry })` factory is retained for source compatibility; it delegates to the same injected library facade.
