# ADR 0005: Transaction and Logging Boundaries

- Status: Accepted

## Context

Create/update are multi-statement units of work. Keyed create must atomically persist both the task and replay result. Every log record must be correlated without leaking task content or secrets.

## Decision

### Transactions

- `better-sqlite3` transactions exist only in `src/repositories/task.repository.js`.
- Unkeyed create inserts and reads back in one `BEGIN IMMEDIATE` transaction.
- Keyed create looks up the scoped key/hash, inserts the task, reads it back and stores the response/hash in the same `BEGIN IMMEDIATE` transaction. A failure rolls back both records.
- Update reads, merges, updates and reads back in one `BEGIN IMMEDIATE` transaction.
- List/get/delete are single SQL statements.
- No SQL or transaction code exists in routes, controllers or services.
- Retry classification and allowed operations are defined in ADR 0006.

### Logging

The centralized JSON-lines logger reads `businessProcessId`, `requestId` and `userId` from AsyncLocalStorage. Callers cannot override reserved context fields. Child loggers identify `http`, `controller`, `service` and `repository` layers. Repository logs include operation/result/duration, not task data. The global error handler logs expected client errors at warn and server failures at error. Parser error messages are not logged because they may echo request content. Sensitive field names are redacted.

## Consequences

- Task creation and idempotency result cannot diverge on transaction failure.
- The repository is the single owner of database operations.
- Log lines across all request layers share the same process ID without manual parameter threading.
- SQLite is synchronous; lock waits and bounded retry delays block the event loop.
