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
- `packages/task-repository/` defines the database-agnostic repository contract and runtime facade. `src/container.js` selects and injects a concrete adapter. `src/repositories/sqlite-task.adapter.js` and `src/repositories/postgres-task.repository.js` own their respective SQL and transactions. `src/repositories/task.repository.js` remains as a backward-compatible factory for existing callers and tests.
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

The SQLite queries are executed by `src/repositories/sqlite-task.adapter.js`; PostgreSQL equivalents are in `src/repositories/postgres-task.repository.js`. `src/config/database.js` executes schema creation and the startup check. Statements use bound parameters; no SQL is built by concatenating user input.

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

## 19. Performance workload and measurement

The production service is a REST API. For the frontend measurements the repository contains a one-file browser UI (`src/prototypes/ui/index.html`: list, filter, create, change status, delete; no external resources, no framework) served at `/` by the static prototype (`src/prototypes/static-app.js`, port 3001, in-memory data) in front of the same API. Browser metrics (Lighthouse, Core Web Vitals) are measured on that page; the service itself is measured by HTTP latency, throughput, database operation duration, event-loop delay, CPU and memory. `npm run perf:lighthouse` (or `make lighthouse`) runs Lighthouse (mobile preset, simulated throttling) against the page and stores the HTML/JSON report and a summary in `reports/performance/lighthouse-*`.

### Workload model

The reproducible load script is `scripts/performance/load-test.js`. It starts the existing Express application against a new temporary SQLite database, seeds a configurable number of tasks, and removes the temporary directory after the run. It never opens `data/tasks.db` or a configured production database. Each worker repeatedly performs this request mix:

| Scenario       | HTTP operation               | Share of generated HTTP requests |  Typical concurrency | Operation volume                     | Character / evaluation                                                       |
| -------------- | ---------------------------- | -------------------------------: | -------------------: | ------------------------------------ | ---------------------------------------------------------------------------- |
| Full task list | `GET /api/tasks`             |                            28.6% | 10 / 20 / 40 workers | 8 per 28-operation cycle             | Read-heavy; full row materialization and JSON payload size; RPS, p50/p95/p99 |
| Status filter  | `GET /api/tasks?status=todo` |                            14.3% | 10 / 20 / 40 workers | 4 per cycle                          | Read-heavy; filter scan and sorting; latency and query plan                  |
| Single task    | `GET /api/tasks/:id`         |                            14.3% | 10 / 20 / 40 workers | 4 per cycle                          | Primary-key lookup; latency and database operation duration                  |
| Create         | `POST /api/tasks`            |                            14.3% | 10 / 20 / 40 workers | 4 per cycle                          | Write transaction; successful response and error count                       |
| Update         | `PATCH /api/tasks/:id`       |                            14.3% | 10 / 20 / 40 workers | 4 per cycle, paired with each create | Write transaction; latency and database operation duration                   |
| Delete         | `DELETE /api/tasks/:id`      |                            14.3% | 10 / 20 / 40 workers | 4 per cycle, paired with each create | Write operation; latency and successful status                               |

The baseline comparison uses 5,000 pre-seeded tasks, 20 concurrent workers, 5 seconds per repetition and 3 repetitions. Separate scaling runs use 10 and 40 workers. Every worker uses the same deterministic request mix. The create/update/delete sequence creates a temporary task and removes it before the next cycle, so the dataset does not grow during a run.

### Measurement and reproduction

- `make load` runs the repeated HTTP load test. Parameters can be overridden with `LOAD_CONCURRENCY`, `LOAD_DURATION`, `LOAD_DATASET`, and `LOAD_REPETITIONS`.
- `make profile` runs the same workload with Node.js CPU and heap profiling enabled.
- `node scripts/performance/sqlite-plan.js` produces `reports/performance/sqlite-query-plan.json` using `EXPLAIN QUERY PLAN` on an isolated in-memory database.
- Each load result includes RPS, mean/p50/p95/p99/max response latency, errors, per-operation latency, repository database-operation duration, process CPU time, RSS/heap usage and event-loop delay.
- The load generator and server run in the same Node process on loopback. CPU time includes both server and HTTP client work; network wait is not independently isolated. SQLite repository durations are separately recorded from repository logs.
- Two generations of reports exist. The first audit pass ran on Node.js v22.16.0 (Linux) and is kept as history (`baseline-final-*`, `load-2026-12-06T15-02-*`, `*.cpuprofile`). The authoritative comparison was repeated on the required runtime, Node.js v24.14.0 (Windows, High performance power plan): `ab-baseline-r1..r3-*` and `ab-after-r1..r3-*`, baseline and after interleaved. Those are the numbers quoted under "Results on Node.js 24". Node.js 24 runs made earlier with the Balanced power plan (`baseline-node24-*`, `after-node24-*`) varied by a factor of two between identical repetitions (95 to 196 RPS) and are kept only as evidence of that effect.
- `node scripts/performance/verify-reports.js` recomputes every figure below from the primary JSON files (including an exact permutation test for the before/after difference) and fails if this document, `standards/architecture-audit.md` or `DEFENSE.md` disagree with them.
- PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` was measured on PostgreSQL 16.15 for the six repository statements at 5,000 and 20,000 rows (`postgres-explain-pg16-2026-12-06.json`) and for the status-index selectivity experiment (`postgres-index-selectivity-pg16-2026-12-06.txt`, reproducible with `scripts/performance/postgres-explain.sql`). That server was a local PostgreSQL in a cloud sandbox, so plan shapes and growth factors are meaningful but absolute milliseconds are not production figures. A second, single-shot run on PostgreSQL 16.16 in a disposable Docker container on the Windows host (`postgres-explain-2026-12-08T16-19-40.572Z.json`, `postgres-index-selectivity-docker-2026-12-08T16-19-41.047Z.txt`, produced by `npm run perf:explain`) confirms the plan shapes and adds the connection-pool measurement; see "PostgreSQL in Docker and pool wait".

### Initial bottleneck evidence

The Node CPU profile identifies the repository's SQLite execution frame (native `better-sqlite3` statement execution and row materialization for the read operations) and Express JSON serialization as the largest sampled application paths. In the baseline profile, that SQLite execution frame accounted for about 23.6% of sampled CPU ticks (self time; the profile cannot separate list, status filter and get-by-ID, so attributing it to the full-list query is an inference supported by the 20,000-row scaling run) and Express `stringify` about 14.7%. SQLite transaction frames accounted for approximately 9.1%. These profiles include the loopback load client, so the percentages are profiler samples, not end-to-end CPU attribution.

The profile below is from the first (Node.js 22.16.0) pass. The Node.js 24 profiles (`baseline-node24-run2.cpuprofile`, `after-node24-run2.cpuprofile`) are stored and summarized by the verifier when present. The SQLite plan shows `SCAN tasks` for the complete list and the status-filter query, and an integer-primary-key search for a single task. A temporary composite `(status, id DESC)` index was tested on the isolated 5,000-row dataset: it changed the filter plan to index search but increased the mean wall time of a 500-query batch from 568.19 ms to 660.07 ms (mean of three runs; about 1.14 ms versus 1.32 ms per query, 16.2% slower). Per-run values are in `reports/performance/sqlite-query-plan.json`; earlier drafts of this document quoted about 579 ms and 680 ms, which the stored report does not reproduce. No SQLite index was added because the measured workload did not justify it. The PostgreSQL deployment already has a separately managed status index (`idx_tasks_status_id ON tasks(status, id DESC)`); the SQLite result does not transfer to a different planner, so it was measured on PostgreSQL (see "PostgreSQL plans and index decision").

### Frontend: web vitals and problems found

Measured in the cloud sandbox with Chromium under a Lighthouse-like mobile emulation (412 px viewport, 4x CPU slowdown, 150 ms RTT, 1.6 Mbit/s), 7 runs, median; the API was a mock with the same JSON contract because the real prototype could not be started there (`web-vitals-sandbox-2026-12-08.json`, script `web-vitals-sandbox-method.cjs`). **These are not Lighthouse scores.** The real Lighthouse 12 run (mobile preset, headless Chrome, 2026-12-08, Windows, prototype UI at `http://127.0.0.1:3001/`, 5 seeded tasks) gave: Performance 100, Accessibility 100, Best Practices 100, SEO 100; FCP 0.6 s, LCP 0.8 s, TBT 0 ms, CLS 0, Speed Index 0.6 s, TTI 0.8 s. Failed audits: _enable text compression_ (score 0.5, estimated saving 6 KiB; the static server sends `index.html` uncompressed), the same saving appears in _document request latency_, and _network dependency tree_ (informational, score 0). One run on a nearly empty list: the score is not a statement about large lists, which the sandbox table below shows degrading (blocking time 490 ms at 5,000 tasks, no render at 20,000). Fix for the one real finding: gzip/brotli on the static response (not applied; it is 6 KiB on a loopback prototype).

| Tasks returned by `GET /api/tasks` |                    FCP = LCP (ms) | CLS | Total blocking time (ms) |            Transfer |
| ---------------------------------- | --------------------------------: | --: | -----------------------: | ------------------: |
| 5                                  |                               316 |   0 |                       30 | 9.2 kB (2 requests) |
| 1,000                              |                               292 |   0 |                       74 |            153.5 kB |
| 5,000                              |                               264 |   0 |                      490 |            746.9 kB |
| 20,000                             | first row not visible within 30 s |   - |                        - |          about 3 MB |

Problems found, from the data:

1. **The list is not paginated, so the frontend inherits the repository's scaling problem.** The page shell paints at the same time regardless of data (FCP 264 to 316 ms), but blocking time grows from 30 ms at 5 tasks to 490 ms at 5,000 and the list does not render at all at 20,000 under a slow mobile profile. This is the same unbounded `findAll` that is bottleneck 1 on the server side (ADR 0012); pagination fixes both.
2. **No text compression.** The server sends the 8.5 kB HTML uncompressed; gzip would make it 2.6 kB (-69%), and JSON list responses compress similarly well. Express has no compression middleware here, and it is normally applied by the reverse proxy in the hosted deployment.
3. **No cache policy beyond the static `max-age` added for the page**; API responses carry no cache headers (correct for mutable task data).
4. What is fine: no layout shift (CLS 0, the list has a reserved height), no render-blocking resources, no console errors, 2 requests, labelled form controls, keyboard focus styles, light and dark colour schemes.

### Results on Node.js 24 (authoritative baseline)

Setup: Node.js v24.14.0, Windows, High performance power plan, 20 workers, 5,000 seeded tasks, 5 s per repetition. Baseline is a clean `git worktree` of `bc06689`; "after" is the working copy with `packages/task-repository`. Each side has 9 runs (3 rounds x 3 repetitions), with the sides interleaved (baseline r1, after r1, baseline r2, ...) to spread drift across both. Values are mean ± sample standard deviation of the 9 runs; the last column is the p-value of an exact two-sided permutation test on the difference of means (all 48,620 splits).

| Metric                          | Baseline (`bc06689`) | After (library) | Change | Permutation p |
| ------------------------------- | -------------------: | --------------: | -----: | ------------: |
| RPS                             |       357.30 ± 37.36 |  349.20 ± 39.35 |  -2.3% |          0.65 |
| Mean response (ms)              |         56.31 ± 6.01 |    57.75 ± 6.64 |  +2.5% |          0.63 |
| p50 (ms)                        |         56.42 ± 5.98 |    57.55 ± 6.85 |  +2.0% |          0.71 |
| p95 (ms)                        |         76.47 ± 9.78 |   79.86 ± 11.55 |  +4.4% |          0.51 |
| p99 (ms)                        |        91.56 ± 22.49 |   94.00 ± 18.75 |  +2.7% |          0.80 |
| Process CPU time (ms / 5 s run) |          5,008 ± 484 |     4,739 ± 385 |  -5.4% |          0.21 |
| CPU time as % of one core       |                99.14 |           93.95 |  -5.2% |          0.23 |
| Repository DB calls, % of wall  |         49.30 ± 4.99 |    51.29 ± 3.90 |  +4.0% |          0.36 |
| Event-loop delay p95 (ms)       |         48.11 ± 5.70 |    49.98 ± 7.07 |  +3.9% |          0.55 |
| `findAll` mean (ms)             |          1.50 ± 0.07 |     1.49 ± 0.06 |  -0.9% |          0.67 |
| RSS after run (MiB)             |       261.78 ± 44.28 |  282.10 ± 31.09 |  +7.8% |          0.26 |
| Peak heap (MiB)                 |         66.11 ± 3.03 |    65.12 ± 2.10 |  -1.5% |          0.42 |
| Errors (sum of 9 runs)          |                    0 |               0 |      - |             - |

Conclusions that the data supports:

- **No measurable difference.** Every p-value is above 0.2. The +18% RPS / -34% p95 improvement seen on Node.js 22 in the first pass was **not reproduced**; it was run-order or machine noise. The extraction is performance-neutral, as designed (same SQL, same behaviour), and no optimization is claimed.
- **Run-to-run spread is about 10%** (RPS coefficient of variation 10.5% and 11.3%) and the first repetition of each three-run report is slower (mean RPS by repetition: baseline 334.94 / 355.69 / 381.26, after 314.94 / 364.35 / 368.32), consistent with JIT warm-up. A single run, or three runs without interleaving, cannot resolve differences smaller than about 15%.
- **Errors: 0** across all 18 runs.

### Where the time goes: CPU versus waiting

- The process used 99.1% (baseline) and 94.0% (after) of one CPU core, so the system is CPU-bound on one thread, not waiting on a disk or network resource. The load client runs in the same process (limitation above), so this thread also pays for generating the requests.
- The repository's synchronous database calls kept that thread busy for 49.3% (baseline) and 51.3% (after) of wall-clock time (sum of per-call repository durations divided by elapsed time). `findAll` (list and status filter) is 45.8% of that database time, `create`/`update`/`remove` 19.0% / 17.8% / 16.7%, `findById` 0.8%.
- HTTP latency is almost entirely queueing for the event loop, not database time. Mean HTTP latency is 53 to 62 ms for **every** operation, including get-by-ID whose database call takes 0.07 ms. Little's law agrees: 20 workers / 0.0563 s mean latency = 355 requests/s, measured 357. Event-loop delay p95 is about 48 ms.
- Memory: peak heap is 65 to 66 MiB and RSS after the run is 262 to 282 MiB with 5,000 seeded tasks. Memory is not the limiting resource; RSS varies by about 17% between runs (garbage-collection timing).
- Write tail: the p95 of the slowest of create/update/remove database calls is 1.7 to 2.3 ms in 11 of 18 runs and 11.4 to 13.6 ms in 7 of 18 runs (2 of 9 baseline, 5 of 9 after). Both sides show the slow mode, so it comes from the host (file sync of the SQLite WAL on this Windows disk), not from the code under test (p = 0.31 for the difference). Because the driver is synchronous, every such stall blocks the event loop.

The scaling runs made earlier under the Balanced power plan (`after-node24-c10-*`, `after-node24-c40-*`, `after-node24-20k-*`) varied by up to a factor of two between identical repetitions and are not used; they were replaced by the runs below.

### Scaling under the High performance power plan (Node.js 24, `npm run perf:scaling`, 2026-12-08)

Three repetitions of 5 s each (`scaling-*-2026-12-08T16-*.json`). Repetition 1 is slower in every configuration (warm-up; in the 20-worker run it also coincided with a write stall, 209 RPS), so the table gives repetitions 2 and 3 ("steady") next to the three-run mean.

| Configuration            | RPS steady (all 3) | Mean latency steady (ms) | p95 / p99 steady (ms) | `findAll` mean (ms) | Event-loop p95 (ms) |
| ------------------------ | -----------------: | -----------------------: | --------------------: | ------------------: | ------------------: |
| 10 workers, 5,000 tasks  |      388.3 (371.7) |                     25.7 |           46.5 / 51.0 |                1.49 |                27.9 |
| 20 workers, 5,000 tasks  |      397.1 (334.6) |                     50.2 |           66.2 / 71.1 |                1.47 |                40.8 |
| 40 workers, 5,000 tasks  |      385.0 (356.4) |                    103.3 |         136.7 / 146.7 |                1.53 |                82.5 |
| 10 workers, 20,000 tasks |      119.6 (117.4) |                     83.4 |         173.9 / 194.1 |                5.87 |               110.7 |

- **Throughput saturates at about 385 to 397 RPS from 10 workers on, and latency grows in proportion to the number of workers** (25.7, 50.2, 103.3 ms for 10, 20, 40 workers; Little's law gives 389, 398 and 387 RPS). Extra concurrency only lengthens the queue; it confirms the single-thread saturation described above.
- **Data size is the second lever.** With 4x the rows, `findAll` is 4.0x slower (1.49 to 5.87 ms), throughput falls 69% (388.3 to 119.6 RPS) and event-loop delay p95 rises from 27.9 to 110.7 ms. This reproduces the Node.js 22 result (-68.5%) on Node.js 24 and matches the linear growth in the PostgreSQL plans.
- Memory: RSS after the run 288 to 377 MiB at 20,000 tasks (peak heap 87 to 102 MiB) versus 151 to 300 MiB (peak heap 61 to 74 MiB) at 5,000 tasks; not limiting.

### PostgreSQL plans and index decision

`EXPLAIN (ANALYZE, BUFFERS)`, PostgreSQL 16.15, median of 7 repetitions, execution time in ms. The status filter used the managed index `idx_tasks_status_id`; data are split evenly across the three statuses. All buffers were shared hits (0 disk reads), so these are warm-cache figures.

| Statement (repository method)     | 5,000 rows | 20,000 rows | Growth for 4x rows | Plan                                                                  |
| --------------------------------- | ---------: | ----------: | -----------------: | --------------------------------------------------------------------- |
| `list` (`findAll()`)              |      0.610 |        2.38 |               3.9x | Index Scan Backward on `tasks_pkey`, 5,000 / 20,000 rows returned     |
| status filter (`findAll(status)`) |      0.539 |        2.19 |               4.1x | Index Scan Backward on `tasks_pkey` + filter (index on status unused) |
| `getById`                         |      0.048 |       0.075 |               1.6x | Index Scan on `tasks_pkey`, 6 buffers                                 |
| `create`                          |      0.191 |       0.249 |               1.3x | ModifyTable (rolled back)                                             |
| `update`                          |      0.154 |       0.203 |               1.3x | Index Scan on `tasks_pkey` + ModifyTable (rolled back)                |
| `remove`                          |      0.106 |       0.130 |               1.2x | Index Scan on `tasks_pkey` + ModifyTable (rolled back)                |

Row counts: 5,000 and 20,000 tasks (1,667/1,667/1,666 and 6,667/6,667/6,666 per status). At 20,000 rows the table is 1,704 kB, the status index 688 kB and the primary key 456 kB. List and filter cost grows linearly with the number of rows (3.9x and 4.1x for 4x rows; buffers touched 83 to 324), while point operations and writes are close to constant. This is the evidence that the unbounded list is the part of the repository that does not scale.

Index experiment (20,000 rows, `scripts/performance/postgres-explain.sql`, three runs; times are the range of the three runs):

| Data distribution and query            | Plan chosen                                                                                       | Execution time (ms) |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------: |
| Even thirds, `status='todo'` (33%)     | Index Scan Backward on `tasks_pkey`, filter drops 13,334 rows; `idx_tasks_status_id` **not used** |        3.27 to 3.66 |
| Same, index scans disabled             | Seq Scan + Sort                                                                                   |        3.24 to 3.77 |
| Skewed, `status='todo'` (1%), no index | Seq Scan + Sort                                                                                   |        1.64 to 1.77 |
| Skewed, `status='todo'` (1%), index    | Bitmap Index Scan on `idx_tasks_status_id`                                                        |        0.29 to 0.38 |
| Skewed, `status='done'` (94%), index   | Index Scan Backward on `tasks_pkey`                                                               |        4.24 to 4.49 |

Decision: **keep** `idx_tasks_status_id` and change nothing. On the evenly distributed benchmark data it is never chosen (the planner prefers walking the primary key backwards), so the SQLite finding that it does not help is confirmed for that distribution. It is about 4.6x faster for a rare status (1% of rows), which is the plausible shape of a long-lived task list, and a status filter that returns most of the table is bounded by row count, not by any index. The skew is an assumption about real usage, not something measured on production data. The index costs 688 kB at 20,000 rows (40% of the 1,704 kB table). The remedy for list cost is pagination, which changes the public API and is recorded as a follow-up in `standards/adr/0012-list-growth-and-status-index.md`.

### PostgreSQL in Docker and pool wait

`npm run perf:explain` (PostgreSQL 16.16 in a disposable `postgres:16-alpine` container, Docker Desktop on Windows, 5,000 rows, one execution per statement, so less robust than the median of 7 above). Execution time in ms: `list` 0.414, status filter 0.419 (0.425 without the index), get-by-ID 0.026, `create` 0.053, `update` 0.146, `remove` 0.047. The plans are the same as in the sandbox run: `list` and the status filter use an Index Scan on `tasks_pkey` (83 shared buffer hits, 0 reads; the status index is not used), point operations use a primary-key lookup. The table is 0.76 MiB.

Pool wait (synthetic: 50 concurrent clients, pool `max` 10, each client holds a connection for about 10 ms): p50 47.86 ms, p95 69.87 ms, max 70.08 ms, minimum 24.11 ms. This is the expected queueing when demand is five times the pool size (5 waves x 10 ms); it measures pool queueing only, not application latency. With the default `DB_POOL_MAX=10` and no `connectionTimeoutMillis`, a burst above ten concurrent database operations waits in proportion to the excess, without a bound.

### Performance expectations and limitations

This project currently has no pagination, so `GET /api/tasks` necessarily materializes and returns the complete task collection. As the dataset grows, this is expected to increase CPU, heap allocation and response size. Adding pagination would change the public API and is outside the current compatibility-preserving extraction. Synchronous `better-sqlite3` operations also execute on the Node event loop; lock waits and retry delays can block other requests. The load report is a local comparative measurement, not a production capacity guarantee.

## Навантажувальний тест: вимога та результат

Прогін `npm run perf:target`: 20 запитів на секунду, 120 секунд, 5 000 задач, сервер окремим процесом, SQLite.

| Вимога                | Результат |
| --------------------- | --------- |
| 20 запитів на секунду | 19,96     |
| p95 не більше 500 мс  | 19,4 мс   |
| Помилок менше 1 %     | 0 з 2 395 |

Звіт: `reports/performance/target-2026-12-09T09-50-49.223Z.json`.
