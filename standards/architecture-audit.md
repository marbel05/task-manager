# Architecture Audit

- Audit basis: uploaded project at baseline commit `18ff0129578ef31b780965fc4d67fcacc5057c7a`, then reviewed and updated for the laboratory requirements.
- Scope: source, tests, docs, runtime composition, static prototype, SQLite access, request context and logging.

## Layering

The architecture remains `Routes -> Controllers -> Services -> Repositories`.

- Routes only register HTTP method/path/controller mappings.
- Controllers validate HTTP path/header input, call services and write status/body responses.
- Services validate normalized task data and coordinate business operations.
- Repositories own all SQL, prepared statements and SQLite transactions.
- `container.js` is the composition root. `bootstrap.js` opens and verifies SQLite before `listen()` accepts traffic.
- `app.js` installs request context and request logging, parses JSON, restores context, routes, 404 handling and one global error handler.
- The static prototype uses the same HTTP/business layers with an in-memory repository; it does not import database modules.

No SQL or transaction statements are present in routes, controllers or services. No broad architecture rewrite was required.

## Database and transactions

`tasks` stores task data. `idempotency_records` stores `(user_id, idempotency_key)`, SHA-256 payload hash, exact JSON task response, task reference and timestamp. The composite unique constraint is the final concurrency guard. Indexes support uniqueness, timestamp-based maintenance and task lookup. `createDatabase()` applies `CREATE TABLE/INDEX IF NOT EXISTS` schema setup before the server starts. `src/config/migrations/001-idempotency.sql` is the corresponding additive migration SQL.

Unkeyed create and update use `BEGIN IMMEDIATE` repository transactions. Keyed create performs key lookup, task insert/read-back and idempotency result insert in the same transaction. Any thrown error rolls back the entire transaction. A key/payload mismatch returns 409 without inserting another task. The record is retained after task deletion so the original create response remains replayable.

There is not yet a general numbered migration runner or `PRAGMA user_version` history. Existing DB files receive the additive idempotency table/indexes automatically at startup.

## Idempotency and retry

`POST /api/tasks` without a key remains a normal non-idempotent create (201 every time), with no automatic retry. With a valid key, first use returns 201, same key/same normalized payload returns the stored task with 200, and same key/different payload returns 409. Keys are scoped by trusted `userId`; anonymous requests use `system`.

The repository retries only transient `SQLITE_BUSY*`/`SQLITE_LOCKED*` failures for read-only list/get and keyed create. Default limit: three attempts, with 20 ms and 40 ms synchronous delays. Keyed create is retryable because the transaction is rolled back and the key/hash/result are atomic. Unkeyed create, update and delete are not retried. Non-lock SQLite failures fail immediately (500); exhausted lock contention returns 503 with `Retry-After: 1`.

## Request context and logging

The first/root middleware creates `requestId` and `businessProcessId` (valid caller-supplied process ID or request ID). It sets `userId` from a trusted `req.authenticatedUser.id` integration context or injected resolver; otherwise `system`. `X-User-Id` is deliberately ignored. Full authentication is not implemented. `AsyncLocalStorage` carries the context and the logger adds the IDs automatically; application functions do not receive raw IDs as parameters. Context is restored after JSON parsing and in finish/error callbacks.

Every structured record has a non-empty businessProcessId in request flows, including middleware, controller, service, repository and global error handling. Startup/shutdown use system process IDs. Logs avoid task content, request bodies, raw headers and credentials; known sensitive keys are redacted.

## N+1 assessment

No N+1 query exists in the current data model: tasks have no related/child entities, and list/filter use one SELECT. Create and update execute a fixed number of statements inside one transaction, independent of the number of returned tasks. If relationships are introduced, use joins or batched `IN` queries rather than one query per row.

## Top-three architectural compromises

1. **Synchronous better-sqlite3:** compact, predictable transaction semantics, but lock waits and retry delays block the event loop. Suitable for the lab/local single-process workload, not high write concurrency.
2. **No full authentication:** the trusted integration seam is present, but anonymous callers share the `system` idempotency scope. A deployed multi-user service must add trusted auth middleware.
3. **No idempotency expiry/general migration ledger:** replay is durable and the additive schema is applied on startup, but records grow indefinitely and future schema evolution needs explicit versioned migrations and retention policy.

## Static prototype

The prototype is wired to `in-memory-task-repository.js` and has no database import. Its task state is isolated per application instance and does not persist across restarts. It supports the same routes/validation and in-memory idempotency semantics for API parity.

## Failure behavior

- Startup DB/schema/health-check failure closes the connection and prevents listening.
- Transaction errors roll back and become generic 500 responses; internal SQLite details are only logged.
- Exhausted transient lock contention becomes 503 with `Retry-After: 1`.
- Invalid JSON/validation errors are 400; oversized body is 413; missing task/route is 404; idempotency payload mismatch is 409.
- The single global error handler maps errors and does not expose stack traces, paths or SQLite messages to clients.
- Shutdown stops accepting connections, waits for in-flight requests and closes SQLite.

## Verification status

All requested commands completed successfully in the task workspace:

- `npm run format:check`: passed.
- `npm run lint`: passed with no errors or warnings.
- `npm run build`: passed.
- `npm run test:smoke`: passed for the SQLite application and static prototype.
- `npm test`: 17 suites, 231 tests passed.
- `npm run test:prototype`: 3 suites, 26 tests passed.

The supplied `node_modules` snapshot had a Jest 30.5.x resolver mismatch, so the package scripts now invoke Jest through a small compatibility resolver. The test cases themselves are the real original and added Jest tests; no tests are skipped or replaced. A clean `npm ci` should still be run after applying the archive to the user's local project.
