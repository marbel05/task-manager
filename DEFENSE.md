# Task Manager — Laboratory Defense Notes

## 1. Implemented scope

The existing Node.js/Express application retains its layered architecture:

`Routes -> Controllers -> Services -> Repositories -> SQLite`

- Routes only map URLs/methods to controller functions.
- Controllers handle request headers/parameters and HTTP responses.
- Services validate and coordinate task operations.
- Repositories own prepared SQL and transactions.
- `src/container.js` is the DI composition root.
- SQLite schema setup and `SELECT 1` verification happen before the server starts listening.
- A single global error handler maps application, parser and unexpected errors to safe JSON responses.

## 2. API behavior

- `GET /health`: 200 health document.
- `GET /api/tasks`: 200 array, newest first.
- `GET /api/tasks?status=todo|in_progress|done`: 200 filtered array; invalid status is 400.
- `GET /api/tasks/:id`: 200 task or 404.
- `POST /api/tasks`: 201 created task. Without `Idempotency-Key`, every valid request creates a new task and is not automatically retried.
- `POST /api/tasks` with `Idempotency-Key`: first use returns 201; same key/same normalized payload returns the stored task with 200; same key/different payload returns 409. Keys are 1–128 visible ASCII characters and scoped to trusted userId.
- `PATCH /api/tasks/:id`: 200 updated task or 404; update is transactional and last-write-wins.
- `DELETE /api/tasks/:id`: 204 or 404.
- Validation errors are 400, oversized body 413, database failure 500, exhausted SQLite lock 503 with `Retry-After: 1`.

## 3. Idempotency and transactions

The repository hashes the normalized task payload using SHA-256. The unique `(user_id, idempotency_key)` key, task insert/read-back and stored response insert are handled in one `BEGIN IMMEDIATE` transaction. If any statement fails, SQLite rolls back both task and idempotency record. A later identical request replays the original task response. A mismatch returns 409. Idempotency records are retained indefinitely and remain after task deletion; no expiry cleanup is currently implemented.

`src/config/database.js` applies the additive idempotency schema at startup. The corresponding SQL is `src/config/migrations/001-idempotency.sql`. This is not yet a general numbered migration runner.

## 4. Retry policy

Only `SQLITE_BUSY*` and `SQLITE_LOCKED*` are transient. The repository makes at most three attempts by default, with 20 ms then 40 ms synchronous backoff. Retries are enabled only for read-only list/get and keyed create transactions. Keyed create is safe because the failed transaction rolls back and the key/hash/result are atomic. Unkeyed create, update and delete are not retried. Other database errors fail immediately; exhausted lock errors return 503.

## 5. DI, request context and identity

The root middleware establishes `requestId`, `businessProcessId` and `userId`. `businessProcessId` accepts a valid `X-Business-Process-Id` for cross-request correlation or defaults to requestId. `AsyncLocalStorage` propagates the context and the logger reads it automatically. The context is restored after JSON parsing and in asynchronous response/error callbacks.

Full authentication is not implemented. The default `userId` is `system`. An integration may set `req.authenticatedUser.id` before the root context middleware or inject a trusted `resolveUserId` callback. `X-User-Id` is not trusted. Anonymous callers therefore share the `system` idempotency scope.

## 6. Logging and data safety

Every structured JSON log line includes `businessProcessId`, `requestId` and `userId`, including HTTP middleware, controller, service, repository and global error-handler records. Startup/shutdown logs use system process IDs. Logs include operation names, task IDs, status, counts and durations, but not task titles/descriptions, request bodies, arbitrary headers or tokens. Sensitive keys are redacted; parser error messages are omitted because they can echo body fragments.

## 7. Static prototype

`npm run start:prototype` runs the static in-memory prototype. It reuses HTTP/business layers but uses `src/prototypes/in-memory-task-repository.js`; it does not import SQLite or open a database. Its data is isolated per application instance and is not durable across restarts. In-memory idempotency is for API parity only.

## 8. N+1 and architectural compromises

There is no N+1 query in the current schema: tasks have no related entities and list/filter are one SELECT. Create/update use a fixed number of statements, not a query per task. Future relationships should use joins or batched queries.

Top-three compromises:

1. Synchronous SQLite blocks the event loop while waiting for locks; suitable for a local lab, not high-concurrency workloads.
2. Authentication is an integration seam only; anonymous users share the `system` scope.
3. Idempotency records do not expire and there is no general migration ledger; retention and versioned migration policy remain future work.

## 9. Test and verification commands

Run from the project root:

```sh
npm ci
npm run format:check
npm run lint
npm run build
npm run test:smoke
npm test
npm run test:prototype
```

The implementation adds integration coverage for first keyed create, replay, payload conflict, key scope, rollback, unkeyed behavior and malformed keys, plus unit coverage for retry success/exhaustion. Actual test counts and command results are recorded in the handoff only after the corresponding commands complete successfully in a consistent dependency environment.
