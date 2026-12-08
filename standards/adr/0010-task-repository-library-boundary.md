# ADR 0010: Database-agnostic Task Repository Library Boundary

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decision makers:** Task Manager maintainers

## Context and problem statement

The performance audit identified the task persistence path as a major hot path. A CPU profile (Node.js 22) attributed approximately 23.6% of sampled CPU ticks to the repository's SQLite execution frame, which covers list, status filter and get-by-ID together; the Node.js 24 measurements show the repository's synchronous database calls occupying about half of the single event-loop thread (see ADR 0012). The same repository implementation also contained adapter-independent operation timing and logging alongside SQLite-specific retry handling and SQL.

The application supports both synchronous SQLite and asynchronous PostgreSQL. The application-facing repository contract must not depend on either driver, and the existing sync/async behavior must remain compatible.

## Decision

Create the private local package `packages/task-repository` as the stable application-facing repository library. It owns:

- the runtime repository facade;
- the public operation names and result forwarding;
- adapter-contract validation;
- common operation timing and structured start/completion/failure logging;
- the TypeScript public contract and generated declaration file.

The package receives a `TaskRepositoryAdapter` and a `RepositoryLogger` through its factory. It imports no database driver, does not open connections, and does not choose an adapter.

Database-specific SQL and transactions remain in the application adapters:

- `src/repositories/sqlite-task.adapter.js`;
- `src/repositories/postgres-task.repository.js`.

SQLite retry policy remains in the SQLite adapter because it depends on SQLite lock error codes and transaction semantics. The previous `src/repositories/task.repository.js` export remains as a compatibility factory for existing callers; new application composition uses the library directly.

## Consequences

- SQLite and PostgreSQL implement the same injected contract while retaining their synchronous/asynchronous execution models.
- The library can be tested with in-memory fakes without a database or driver.
- A new adapter can be introduced without changing the library package.
- SQL, connection pools, transactions and SQLite retry policy remain outside the database-agnostic package.
- This is an architectural extraction, not a query optimization. The benchmark does not establish that extraction itself improves throughput.
- The full-list API and its response serialization remain the primary performance limitations; pagination would require a separately reviewed API change.

## Evidence

The supporting measurements, CPU profiles, SQLite query plans and limitations are in `reports/performance/` and `standards/architecture-audit.md`.
