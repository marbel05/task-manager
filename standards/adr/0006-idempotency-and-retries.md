# ADR 0006: Idempotency and Bounded SQLite Retries

- Status: Accepted

## Context

A client may lose a response after the server has committed a create. Repeating an unkeyed POST can create a duplicate. SQLite can also report temporary lock contention. The application must distinguish a safely replayable operation from a write whose outcome is uncertain.

## Decision

### POST idempotency

`POST /api/tasks` optionally accepts `Idempotency-Key` (1–128 visible ASCII characters). Without the header, behavior is unchanged: every valid request is a new create and the server does not automatically retry it. With the header:

- The key is unique within the trusted `userId` scope (`system` when authentication is absent).
- The repository hashes the normalized, validated task payload with SHA-256.
- A first request inserts the task and its serialized response/hash in one `BEGIN IMMEDIATE` transaction. Either both rows commit or both roll back.
- A repeated key and matching hash returns the stored task with HTTP 200 and does not insert another task.
- A repeated key and different hash returns HTTP 409 `IDEMPOTENCY_CONFLICT`.
- A new keyed request returns HTTP 201.
- The response body is the task object in all successful cases. The first response and replay therefore have the same body.
- Records are retained indefinitely in this version. There is no TTL or cleanup job; retention/expiry needs a separate policy decision.
- Key reuse is isolated by trusted `userId`. `X-User-Id` is not trusted. An integration can populate `req.authenticatedUser` before the root request-context middleware or provide a trusted `resolveUserId` callback.

The `idempotency_records` table has a unique constraint on `(user_id, idempotency_key)` plus indexes on `created_at` and `task_id`. The repository transaction handles concurrent duplicate keys; SQLite's write lock serializes the critical section.

### Retry policy

The repository uses at most three attempts by default, with linear synchronous delays of 20 ms and 40 ms (configurable internally and capped at five attempts/250 ms delay). Only `SQLITE_BUSY*` and `SQLITE_LOCKED*` are classified as transient.

Automatic retry is limited to read-only `findAll`/`findById` and keyed create transactions. A keyed create is safe to replay because the key, scope, hash lookup, task insert, and response insert are atomic. A failed transaction is rolled back before another attempt. Unkeyed create, update, and delete are not retried. Other SQLite errors are returned immediately as `DATABASE_ERROR` (500); exhausted lock contention is `DATABASE_BUSY` (503, `Retry-After: 1`).

The synchronous driver blocks the event loop during SQLite busy timeout and retry delays. This is acceptable for the lab's single-process local SQLite scope, not a high-concurrency deployment strategy.

## Alternatives Considered

- **No idempotency store:** rejected because a lost POST response could create duplicates.
- **Unique task title:** rejected because duplicate titles are valid business data.
- **Retry every write on SQLITE_BUSY:** rejected because unkeyed operations may have uncertain outcomes and must not be replayed blindly.
- **TTL/automatic key cleanup:** deferred; expiry semantics and safe retention windows are not specified by the lab.
- **Async driver or database server:** deferred because it changes the deployment and dependency model.

## Consequences

- Clients can safely retry keyed POSTs within the same trusted user scope.
- Unkeyed POST remains intentionally non-idempotent and is never automatically retried.
- Idempotency records grow until an explicit retention policy is added.
- A user scope defaults to `system` until a trusted authentication/integration layer supplies a user ID.
