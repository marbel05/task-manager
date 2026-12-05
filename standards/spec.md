# Task Manager - Technical Specification

This specification describes the implemented behavior. Every statement is covered by code in `src/` and by automated tests in `tests/`.

## 1. Purpose and Capabilities

Task Manager is a REST API for creating, viewing, updating, filtering, and deleting tasks. Tasks are stored in SQLite for local development and PostgreSQL when `DATABASE_URL` is configured (staging/production).

Capabilities:

- list all tasks and filter them by status;
- get a task by ID;
- create a task with a title, a description, a status, and an optional deadline;
- partially update a task;
- delete a task;
- readiness check at `/health`;
- deployed build metadata at `/version` (`sha` is the deployed commit SHA);
- a request context (`requestId`, `businessProcessId`, `userId`) that is returned in response headers and added to every log record;
- structured JSON logging from every layer, including database operations;
- a standalone prototype of the same API on static in-memory data (section 12).

Supported task statuses: `todo`, `in_progress`, and `done`.

Out of scope in the current version: full authentication, pagination, task relationships, idempotency-key expiry, and retries for unkeyed writes.

## 2. Technology Stack

- JavaScript ES Modules
- Node.js 24
- Express 5
- Local SQLite with better-sqlite3; hosted PostgreSQL with `pg`
- Jest and Supertest
- ESLint and Prettier
- Husky and GitHub Actions

## 3. Architecture

The application follows a modular layered architecture. Every layer is created by a factory that receives its dependencies explicitly (ADR 0004).

- `src/server.js` is the process entry point: it reads the configuration (`PORT`, `DATABASE_PATH`, `LOG_LEVEL`), calls `startServer`, and registers `SIGINT` and `SIGTERM` handlers.
- `src/bootstrap.js` starts the application in a controlled order (section 11).
- `src/container.js` is the composition root and wires `db -> repository -> service -> controller -> app`.
- `src/app.js` configures Express: request context, request logging, JSON parsing, routes, the unknown-route handler, and the global error handler.
- `src/routes/task.routes.js` maps HTTP methods and URLs to controllers. It contains no logic.
- `src/controllers/task.controller.js` validates the task ID, calls the service, and writes HTTP responses.
- `src/services/task.service.js` validates input, applies business rules, and raises `ValidationError` and `NotFoundError`.
- `src/validation/task.validation.js` contains the validation rules shared by create and update.
- `src/repositories/task.repository.js` is the only module that executes SQL queries and transactions.
- `src/config/database.js` opens SQLite locally or a PostgreSQL pool when `DATABASE_URL` is set. Hosted startup runs only structural migrations through `src/config/migrate.js`, then performs a database readiness check before accepting traffic. Data migrations, seed, and index creation are separate explicit operations.
- `src/errors/app-errors.js` defines `AppError`, `ValidationError`, `NotFoundError`, `IdempotencyConflictError`, `DatabaseError`, and `DatabaseBusyError`.
- `src/middleware/` contains the request context, request logging, the unknown-route handler, and the global error handler.
- `src/context/request-context.js` stores the request context in `AsyncLocalStorage`.
- `src/logging/logger.js` is the centralized structured logger.
- `src/lifecycle/` contains `listen.js` (start an HTTP server and wait until it listens) and `shutdown.js` (graceful shutdown).
- `src/prototypes/` contains the standalone static prototype (section 12).
- `tests/unit/`, `tests/integration/`, and `tests/prototypes/` contain automated tests; `scripts/smoke-test.js` starts real server processes.
- `standards/` contains engineering standards and architecture decisions.

Request flow:

HTTP request -> Request context -> Request logger -> JSON parser -> Route -> Controller -> Service -> Repository -> SQLite (local) or PostgreSQL (hosted).

Boundaries:

- Routes only map URLs to controller methods.
- Controllers know HTTP (request, response, status codes) but contain no SQL and no transactions.
- Services contain validation and business rules and know nothing about HTTP or SQL.
- Repositories contain SQL and transactions and know nothing about HTTP.
- Any error thrown in a layer is converted into a response by the single global error handler.

## 4. Data Model

The database has two tables. SQLite file: `data/tasks.db` by default (`DATABASE_PATH` overrides it).

`tasks`:

| Field       | Type    | Constraints                                                          |
| ----------- | ------- | -------------------------------------------------------------------- |
| id          | INTEGER | Primary key, autoincrement                                           |
| title       | TEXT    | `NOT NULL`                                                           |
| description | TEXT    | `NOT NULL`, default `''`                                             |
| status      | TEXT    | `NOT NULL`, default `'todo'`, `CHECK` in the three statuses          |
| deadline    | TEXT    | Nullable; an ISO 8601 date or datetime (validated by the service)    |
| created_at  | TEXT    | `NOT NULL`, default `CURRENT_TIMESTAMP` (UTC, `YYYY-MM-DD HH:MM:SS`) |
| updated_at  | TEXT    | `NOT NULL`, default `CURRENT_TIMESTAMP`; set on every update         |

- Primary key: `id`.
- Foreign keys: none. A task has no relationships to other entities in the current version. `PRAGMA foreign_keys = ON` is still enabled so that future foreign keys are enforced.
- Unique constraints: none. Two tasks may have the same title.
- Indexes: task primary key; `idempotency_records` has a unique composite index on `(user_id, idempotency_key)` and secondary indexes on `created_at` and `task_id`. Hosted PostgreSQL additionally creates `idx_tasks_status_id` through the separate concurrent-index operation.
- The `deadline` format is validated by the service, not by the database.

Schema definition (`src/config/database.js`):

```sql
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo'
    CHECK (status IN ('todo', 'in_progress', 'done')),
  deadline TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

`idempotency_records` (also applied by `src/config/database.js`):

```sql
CREATE TABLE IF NOT EXISTS idempotency_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  task_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_idempotency_records_created_at ON idempotency_records(created_at);
CREATE INDEX IF NOT EXISTS idx_idempotency_records_task_id ON idempotency_records(task_id);
```

For local SQLite, `src/config/database.js` creates the local schema idempotently when opening the file. For hosted PostgreSQL, numbered structural SQL migrations live in `src/config/migrations/postgres/structural/` and are recorded in `schema_migrations`. Data transformations live in `src/config/migrations/postgres/data/` and are recorded separately in `data_migrations`; they are never loaded by the application startup runner. Each migration is transactional, uses a PostgreSQL advisory transaction lock, and stores a SHA-256 checksum. Applied migration files are immutable; changes require a new version. Seed and concurrent index creation are separate operational commands.

## 5. API

Base path: `/api/tasks`.

| Method | Endpoint                 | Purpose                                                   |
| ------ | ------------------------ | --------------------------------------------------------- |
| GET    | `/api/tasks`             | List tasks                                                |
| GET    | `/api/tasks?status=todo` | Filter tasks by status                                    |
| GET    | `/api/tasks/:id`         | Get one task                                              |
| POST   | `/api/tasks`             | Create a task                                             |
| PATCH  | `/api/tasks/:id`         | Partially update a task                                   |
| DELETE | `/api/tasks/:id`         | Delete a task                                             |
| GET    | `/health`                | Health check                                              |
| GET    | `/version`               | Deployed commit SHA (`{"version":"<sha>","sha":"<sha>"}`) |

### Task object

```json
{
  "id": 1,
  "title": "Complete the lab",
  "description": "Finish the assignment",
  "status": "todo",
  "deadline": "2026-12-31",
  "created_at": "2026-11-23 10:00:00",
  "updated_at": "2026-11-23 10:00:00"
}
```

### Parameters

| Parameter | Where | Used by             | Rule                                                    |
| --------- | ----- | ------------------- | ------------------------------------------------------- |
| `id`      | path  | get, update, delete | Positive safe integer                                   |
| `status`  | query | list                | One of `todo`, `in_progress`, `done`; omitted means all |

### Request bodies

Requests with a body must use `Content-Type: application/json`. A body with another content type is not parsed and is treated as a missing body. The body limit is 100 KB.

- `POST /api/tasks`: `{ "title": string (required), "description": string, "status": string, "deadline": string | null }`. All fields except `title` are optional.
- `PATCH /api/tasks/:id`: any of `title`, `description`, `status`, `deadline`. At least one supported field is required. `"deadline": null` clears the deadline.
- `GET` and `DELETE` have no body.

### Headers

| Header                  | Direction | Meaning                                                                                     |
| ----------------------- | --------- | ------------------------------------------------------------------------------------------- |
| `Content-Type`          | request   | `application/json` for `POST` and `PATCH`                                                   |
| `X-Request-Id`          | request   | Optional. A valid value is used as the `requestId`, otherwise a UUID is generated           |
| `X-Business-Process-Id` | request   | Optional. A valid value is used as the `businessProcessId`, otherwise it equals `requestId` |
| `X-Request-Id`          | response  | The `requestId` of the request                                                              |
| `X-Business-Process-Id` | response  | The `businessProcessId` of the request                                                      |
| `Retry-After`           | response  | `1`, only with status 503                                                                   |
| `Idempotency-Key`       | request   | Optional for POST; 1–128 visible ASCII characters; scoped to trusted userId                 |
| `X-User-Id`             | request   | Ignored; never used as proof of authentication or identity                                  |

A valid identifier has 8 to 64 characters from `A-Z a-z 0-9 . _ -`. An invalid value is ignored. Express adds a weak `ETag` to `GET` responses, so a conditional `GET` with `If-None-Match` may return 304.

### Success responses

| Operation                               | Status | Body                                                |
| --------------------------------------- | ------ | --------------------------------------------------- |
| List / filter                           | 200    | Array of tasks, newest first                        |
| Get by ID                               | 200    | Task object                                         |
| Create without key / first keyed create | 201    | Created task object                                 |
| Replay of keyed create                  | 200    | Previously stored task object                       |
| Update                                  | 200    | Updated task object                                 |
| Delete                                  | 204    | Empty                                               |
| `GET /health`                           | 200    | `{ "status": "ok", "application": "Task Manager" }` |

Error responses are described in section 9. Every error body has the form `{ "error": "<message>" }`.

## 6. Scenarios

All scenarios pass through the request context, the request logger, the JSON parser, and the global error handler. A failure at any step is converted into the response described in section 9 and the rest of the scenario is skipped.

### List tasks

1. Client sends `GET /api/tasks`.
2. Controller passes the optional `status` query value to the service.
3. Service accepts an absent filter and calls the repository.
4. Repository runs `SELECT * FROM tasks ORDER BY id DESC` (query Q1).
5. API returns 200 with an array of tasks, newest first. The array is empty when there are no tasks.

### Filter tasks by status

1. Client sends `GET /api/tasks?status=todo`.
2. Service validates that the status is `todo`, `in_progress`, or `done`.
3. Repository runs query Q2.
4. API returns 200 with the matching tasks, newest first.
5. An unknown or repeated status value (for example `?status=x` or `?status=a&status=b`) returns 400 `Invalid task status`.

### Get a task by ID

1. Client sends `GET /api/tasks/:id`.
2. Controller validates that the ID is a positive safe integer.
3. Service asks the repository for the task (query Q3).
4. API returns 200 with the task, or 404 `Task not found`.

### Create a task

1. Client sends `POST /api/tasks` with a JSON body.
2. Controller passes the body to the service.
3. Service validates `title`, `status`, `description`, and `deadline` (section 8) and normalizes the values.
4. Repository inserts the task and reads it back in one transaction (queries Q4 and Q3).
5. With no `Idempotency-Key`, each request creates a new task and returns 201; no automatic create retry is attempted.
6. With a key, the repository hashes the normalized payload and checks `(user_id, key)` inside a `BEGIN IMMEDIATE` transaction. First use inserts the task and stored response atomically and returns 201. Same key/same payload returns the stored task with 200. Same key/different payload returns 409 `IDEMPOTENCY_CONFLICT`. A failed transaction rolls back both inserts.

### Update a task

1. Client sends `PATCH /api/tasks/:id` with a JSON body containing one or more fields.
2. Controller validates the ID.
3. Service validates the supplied fields. An empty body or a body without supported fields is rejected.
4. Repository reads the current task, merges the supplied fields, writes the result, and reads it back in one transaction (queries Q3, Q5, and Q3).
5. API returns 200 with the updated task, or 404 `Task not found` when the task does not exist.

### Delete a task

1. Client sends `DELETE /api/tasks/:id`.
2. Controller validates the ID.
3. Service asks the repository to delete the task.
4. Repository runs query Q6 and reports whether a row was deleted.
5. Service raises `Task not found` when no row was deleted.
6. API returns 204 with no body, or 404 `Task not found`.

## 7. SQL Queries

Only `src/repositories/task.repository.js` executes these queries, and `src/config/database.js` executes the schema and the startup check. All of them are prepared statements with bound parameters. No SQL is built by string concatenation.

| ID  | Operation                | SQL                                                                                                                       |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Q0  | Startup check            | `SELECT 1 AS ok`                                                                                                          |
| Q1  | List                     | `SELECT * FROM tasks ORDER BY id DESC`                                                                                    |
| Q2  | Filter by status         | `SELECT * FROM tasks WHERE status = ? ORDER BY id DESC`                                                                   |
| Q3  | Get by ID                | `SELECT * FROM tasks WHERE id = ?`                                                                                        |
| Q4  | Insert                   | `INSERT INTO tasks (title, description, status, deadline) VALUES (?, ?, ?, ?)`                                            |
| Q5  | Update                   | `UPDATE tasks SET title = ?, description = ?, status = ?, deadline = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`      |
| Q6  | Delete                   | `DELETE FROM tasks WHERE id = ?`                                                                                          |
| Q7  | Idempotency lookup       | `SELECT request_hash, response_json FROM idempotency_records WHERE user_id = ? AND idempotency_key = ?`                   |
| Q8  | Store idempotency result | `INSERT INTO idempotency_records (user_id, idempotency_key, request_hash, response_json, task_id) VALUES (?, ?, ?, ?, ?)` |

Additional idempotency SQL (all prepared statements in the repository):

- Lookup: `SELECT request_hash, response_json FROM idempotency_records WHERE user_id = ? AND idempotency_key = ?`.
- Store: `INSERT INTO idempotency_records (user_id, idempotency_key, request_hash, response_json, task_id) VALUES (?, ?, ?, ?, ?)`.

Transactions (ADR 0005 and ADR 0006):

- Unkeyed create runs Q4 followed by Q3 in one `BEGIN IMMEDIATE` transaction.
- Keyed create performs lookup, then Q4/Q3 and the idempotency insert in one `BEGIN IMMEDIATE` transaction.
- Update runs Q3, Q5, and Q3 in one `BEGIN IMMEDIATE` transaction.
- If any statement of a transaction fails, the whole transaction is rolled back and the operation fails; expected key/payload mismatch returns 409, other database failures return 500.
- Q1, Q2, Q3 (standalone), and Q6 are single statements and use SQLite's implicit atomicity.

## 8. Validation Rules and Business Constraints

| Field         | Create                                                | Update (PATCH)                                              |
| ------------- | ----------------------------------------------------- | ----------------------------------------------------------- |
| `title`       | Required non-empty string, trimmed                    | If supplied: non-empty string, trimmed                      |
| `status`      | Optional (also `null`), one of the three statuses     | If supplied: one of the three statuses                      |
| `description` | Optional string, trimmed; defaults to an empty string | If supplied: string, trimmed                                |
| `deadline`    | Optional; `null` or a valid ISO 8601 date/datetime    | If supplied: `null` (clears the deadline) or valid ISO date |

- A valid deadline is a real calendar date in the form `YYYY-MM-DD`, optionally followed by `THH:mm`, `THH:mm:ss`, or `THH:mm:ss.sss` and an optional `Z` or `+HH:MM` offset. Examples: `2026-12-31`, `2026-12-31T18:30:00Z`. `2026-02-30` and the empty string are rejected.
- Unknown fields are ignored. A PATCH body must contain at least one supported field; an empty body or a body with only unknown fields is rejected.
- The task ID must be a positive safe integer.
- The same rules are used by create and update (`src/validation/task.validation.js`).
- Business constraints: a task always has a non-empty title and one of the three statuses (also enforced by `NOT NULL` and `CHECK` in the database). There are no uniqueness rules and no status transition rules: any status may be set at any time.
- Updates are last-write-wins: there is no version field or `If-Match` check.

## 9. Error Scenarios

| Situation                                                      | Status | Response body                                                              |
| -------------------------------------------------------------- | ------ | -------------------------------------------------------------------------- |
| Request body is not valid JSON                                 | 400    | `{ "error": "Invalid JSON body" }`                                         |
| Request body is larger than 100 KB                             | 413    | `{ "error": "Request body is too large" }`                                 |
| Other client error raised by Express                           | 4xx    | `{ "error": "Invalid request" }`                                           |
| Unknown route                                                  | 404    | `{ "error": "Route not found" }`                                           |
| Task ID is not a positive integer                              | 400    | `{ "error": "Invalid task ID" }`                                           |
| Invalid status in the filter or in the body                    | 400    | `{ "error": "Invalid task status" }`                                       |
| Create without a valid title                                   | 400    | `{ "error": "Task title is required" }`                                    |
| Update with an empty or non-string title                       | 400    | `{ "error": "Task title cannot be empty" }`                                |
| Description is not a string                                    | 400    | `{ "error": "Description must be a string" }`                              |
| Deadline is neither a string nor `null`                        | 400    | `{ "error": "Deadline must be a string or null" }`                         |
| Deadline is not a valid ISO 8601 date                          | 400    | `{ "error": "Deadline must be a valid ISO 8601 date" }`                    |
| PATCH with an empty body                                       | 400    | `{ "error": "At least one field is required" }`                            |
| PATCH with only unknown fields                                 | 400    | `{ "error": "At least one supported field is required" }`                  |
| Task does not exist (get, update, delete)                      | 404    | `{ "error": "Task not found" }`                                            |
| Same Idempotency-Key with a different normalized payload       | 409    | `{ "error": "Idempotency key was already used with a different request" }` |
| Malformed Idempotency-Key (not 1–128 visible ASCII characters) | 400    | `{ "error": "Invalid Idempotency-Key" }`                                   |
| Database remains locked after bounded retries                  | 503    | `{ "error": "Database is busy" }` and `Retry-After: 1`                     |
| Other database failure (query, closed database)                | 500    | `{ "error": "Database error" }`                                            |
| Any other unexpected error                                     | 500    | `{ "error": "Internal server error" }`                                     |

Rules:

- Validation and not-found errors are `AppError` subclasses with a fixed HTTP status. The global error handler (`src/middleware/error-handler.js`) is the only place that turns errors into responses. Controllers and services contain no `try/catch`.
- HTTP 409 is used only when an existing idempotency key in the same trusted user scope is reused with a different normalized payload. A SQLite lock is not a 409; it is retried within the repository policy and then reported as 503 if attempts are exhausted.
- A database failure is wrapped by the repository into `DatabaseError` (or `DatabaseBusyError`), the transaction is rolled back, and the response never exposes the SQLite message, a stack trace, or file paths, regardless of `NODE_ENV`. Details are written to the log with the identifiers of the request.
- Errors with a 5xx status are logged at `error` level with the stack trace; errors with a 4xx status are logged at `warn` level. The message of a third-party parser error is not logged, because it may contain a fragment of the request body.
- If a response has already been started, the error is passed to Express's default handler, which closes the connection.

## 10. Request Context and Logging

Request context (stored in `AsyncLocalStorage`, never passed through function parameters):

| Field               | Source                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `requestId`         | A valid `X-Request-Id` header or a generated UUID                                                                                   |
| `businessProcessId` | A valid `X-Business-Process-Id` header, otherwise the `requestId`                                                                   |
| `userId`            | `req.authenticatedUser.id` from trusted upstream middleware or injected `resolveUserId`; otherwise `system`. `X-User-Id` is ignored |

Work that is not triggered by an HTTP request (startup and shutdown) runs in a system context with `businessProcessId` equal to `startup-<uuid>` or `shutdown-<uuid>` and `userId = system`. Therefore every request log record has a `businessProcessId`; startup/shutdown use their own system IDs. The logger reads it automatically from AsyncLocalStorage.

Logging:

- The logger writes one JSON object per line to stdout with `time`, `level`, `message`, `businessProcessId`, `requestId`, `userId`, and structured fields such as `layer`, `operation`, `taskId`, and `durationMs`. The identifiers are added automatically from the context and cannot be overridden by the caller.
- Every layer logs the start (`debug`) and the result (`info`) of its operation. The repository also logs the duration of every database operation and any failure. The HTTP layer logs the start and the completion of every request with its status and duration.
- Task titles, descriptions, request bodies, headers, and arbitrary query string values are never logged. The logger also redacts keys such as `title`, `description`, `password`, `token`, `authorization`, `cookie`, and `secret`.
- The `LOG_LEVEL` environment variable selects the minimum level: `debug`, `info` (default), `warn`, `error`, or `silent`.

## 11. Startup, Configuration, and Shutdown

Configuration (environment variables):

| Variable            | Default         | Meaning                                                                       |
| ------------------- | --------------- | ----------------------------------------------------------------------------- |
| `PORT`              | `3000`          | HTTP port                                                                     |
| `DATABASE_PATH`     | `data/tasks.db` | SQLite file (`:memory:` is also accepted)                                     |
| `LOG_LEVEL`         | `info`          | Minimum log level                                                             |
| `DATABASE_URL`      | unset           | Hosted PostgreSQL; enables structural migrations at start                     |
| `APP_VERSION`       | `development`   | Deployed commit SHA returned by `/version`                                    |
| `ORIGIN_AUTH_TOKEN` | unset           | When set, all routes except `/health` and `/version` require `X-Origin-Token` |

Startup (`src/bootstrap.js`):

1. Open the database. SQLite creates its local schema; PostgreSQL (when `DATABASE_URL` is set) applies pending structural migrations only (section 17).
2. Run `SELECT 1` (Q0) to check that the database answers queries.
3. Build the application through the composition root.
4. Only then bind the port and accept HTTP requests.

If any step fails (for example the database file cannot be opened or the port is in use), the error is logged with a `startup-<uuid>` business process ID, the database is closed, and the process exits with code 1. The application never serves requests in a half-initialized state.

Shutdown (`src/lifecycle/shutdown.js`) on `SIGINT` or `SIGTERM`: stop accepting connections, close idle keep-alive connections, wait for in-flight requests, close the database, and exit with code 0. A failure exits with code 1, and a forced exit with code 1 happens after 10 seconds. A repeated signal is ignored. On Windows, Node.js terminates the process on `SIGTERM` without running the handler.

## 12. Static Prototype

`src/prototypes/` contains a standalone HTTP API that serves static data from memory and does not use a database.

- `npm run start:prototype` starts it (port 3001 by default, `PORT` overrides it).
- It exposes the same endpoints as the real API (`/health` also reports `"mode": "static-prototype"`).
- It starts with three static tasks (`src/prototypes/static-tasks.js`, deeply frozen). Changes are kept in memory only and are lost on restart. Every application instance has its own copy of the data.
- It reuses the routes, controller, service, validation, request context, logging, and error handling, but is wired to an in-memory repository (`src/prototypes/in-memory-task-repository.js`). No prototype module imports `better-sqlite3`, the database configuration, or the SQLite repository.
- Tests: `npm run test:prototype` (in-process API tests, tests over a real TCP connection, and a clean-process check that `better-sqlite3` is never loaded). `npm run test:smoke` also starts the prototype as a separate process.

## 13. Idempotency, retry and failure policy

`idempotency_records` columns: `id INTEGER PRIMARY KEY AUTOINCREMENT`, `user_id TEXT NOT NULL`, `idempotency_key TEXT NOT NULL`, `request_hash TEXT NOT NULL`, `response_json TEXT NOT NULL`, `task_id INTEGER NOT NULL`, `created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP`; unique `(user_id, idempotency_key)`. The task_id is an audit/reference value; records are retained if the task is later deleted. No FK is used so deleting a task does not invalidate a replay response.

The normalized task payload is hashed with SHA-256. Key length/character validation occurs in the controller. The key itself, payload, title, description, headers, and tokens are not logged. A same-key payload mismatch returns 409. Missing key preserves normal non-idempotent POST behavior.

The repository retries only `SQLITE_BUSY*`/`SQLITE_LOCKED*`: read-only list/get and keyed create (whose transaction rollback and uniqueness scope make replay safe). Default limit is 3 total attempts with 20 ms then 40 ms blocking delays; the maximum configurable attempt count is capped at five and delay at 250 ms. Other DB errors fail immediately; unkeyed create, update, and delete are not retried. Exhausted lock errors return 503 and `Retry-After: 1`.

## 14. N+1 assessment

There is no N+1 query pattern in the current model: tasks have no child/related entities and list/filter operations use one SELECT. Create/update perform a fixed number of statements inside one transaction (not one query per task). If relationships are added, use joins or batched `IN (...)` queries rather than per-row lookups.

## 15. Top-three architectural compromises

1. **Synchronous SQLite driver:** simple repository transactions and no database service, but lock waits/retry delays block the Node event loop. Appropriate for this local single-process lab, not high write concurrency.
2. **No full authentication:** request context supports a trusted integration seam, but anonymous requests share the `system` idempotency scope. Production multi-user deployments must supply trusted identity middleware.
3. **Indefinite idempotency retention:** keyed replay is durable, but the table can grow and needs an explicit retention policy as usage increases.

## 16. Quality Requirements

- Source code must use ES Modules.
- Prettier must pass.
- ESLint must report no errors or warnings.
- Build, smoke tests, and automated tests (including the static prototype tests) must pass.
- Tests use isolated in-memory or temporary databases and never the production file.
- Local database files and secrets must not be committed.
- Changes must pass local quality checks and CI.

## 17. CI/CD, hosted database and deployment

GitHub Actions runs on Node.js 24. The required `quality / required` job runs Prettier, ESLint, build, unit, integration, E2E, smoke, prototype, PostgreSQL migration/seed/index/endpoint checks, Conventional Commit validation, and Docker build. It uses only an ephemeral PostgreSQL service and has no staging/production database or deployment secrets. GitHub branch protection must be enabled manually as documented in `.github/BRANCH_PROTECTION.md`.

After a successful CI workflow caused by a push to `main`, CD checks out the exact CI-tested SHA, publishes an immutable commit-SHA Docker image to GHCR, and deploys the inactive Render service (`blue` or `green`) for staging. Cloudflare Worker switches public traffic only after candidate `/health` succeeds and `/version.sha` matches the release SHA. The previous slot remains running for rollback. Production is a manual deployment through a protected GitHub Environment. GitHub Actions uses the Render and Cloudflare APIs, not SSH.

PostgreSQL structural migrations are the only migrations run automatically during container startup. They are versioned in `schema_migrations`, checksummed, transactionally applied, and serialized with a PostgreSQL advisory transaction lock. Data migrations are separate, explicitly invoked through `npm run migrate:data`, and recorded in `data_migrations`. Seed is opt-in and independent (`npm run seed`, with `SEED_DEMO_DATA=true`). Index creation is independent (`npm run db:indexes`) and uses `CREATE INDEX CONCURRENTLY`; it is never run during application startup or inside a migration transaction. Data migrations, seed and index creation are run by an operator from a trusted machine (`npm run migrate:data`, `npm run seed`, `npm run db:indexes` with `DATABASE_URL` set locally). They are not run by GitHub Actions: the hosting plan used here has no one-off job facility, and CI must hold no database access. The GitHub runner never uses SSH.

All schema changes must follow expand-contract so both blue and green versions remain compatible. Data migrations that are not backward compatible must wait until the old color is retired and the rollback window is closed. A failed migration transaction rolls back its SQL and ledger record together. The `/health` endpoint performs a database readiness check; `/version` returns `APP_VERSION` as both `version` and `sha`. CD bakes the exact Git commit SHA into the immutable image as the `APP_VERSION` build argument, so `/version` cannot drift from the deployed image and a deploy never has to change environment variables of an existing service.

## 18. CI audit and merge policy

- **Required checks (all in the single job `quality / required`):** Prettier, ESLint, build, unit, integration, e2e, smoke, prototype, PostgreSQL migration/seed/index/HTTP tests, Conventional Commits (PR title, every PR commit, direct push), shell syntax and Docker build.
- **Merge policy:** branch protection on `main` requires a pull request, the status check `quality / required`, an up-to-date branch, and blocks force pushes and deletions; merge commits are disabled (squash/rebase only). See `.github/BRANCH_PROTECTION.md`.
- **CD target:** every commit that reaches `main` with green CI is deployed automatically to staging (blue-green on Render behind a Cloudflare Worker), reachable from the internet; production is a manual, approved dispatch.
- **Audit:** `node scripts/audit-ci.js` injects one violation per check, runs the CI command, and requires a non-zero exit code; results are in `AUDIT_CI.md`. The GitHub-side audit (red PR, blocked merge) is documented there too.
- **Regression tests:** `tests/unit/ci-boundaries.test.js` fails if CI gains deployment/database secrets, if any workflow or script uses SSH, or if container start runs anything but structural migrations.
