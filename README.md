# Task Manager API

A REST API for creating, viewing, updating, filtering, and deleting tasks. The project demonstrates a modular application architecture, automated testing, engineering standards, and continuous integration.

## Technology Stack

- JavaScript ES Modules
- Node.js 24
- Express 5
- SQLite with better-sqlite3 and PostgreSQL with `pg`
- A database-agnostic TypeScript repository contract in `packages/task-repository/`, with injected SQLite/PostgreSQL adapters
- Jest and Supertest
- ESLint and Prettier
- Husky Git hooks
- GitHub Actions CI

## Features

- Create tasks with a title, description, status, and optional deadline.
- List all tasks or filter them by status.
- Retrieve a task by ID.
- Partially update an existing task.
- Delete tasks.
- Check API health using `/health`.
- Structured JSON logging; every record has a `businessProcessId` (from `X-Business-Process-Id` or the request ID, returned in the `X-Request-Id` and `X-Business-Process-Id` response headers).
- A standalone static prototype API that does not use a database.

Supported task statuses: `todo`, `in_progress`, and `done`.

## Getting Started

### Prerequisites

Install Node.js 24 and npm.

### Installation

Install the project dependencies:

```bash
npm ci
```

### Run in development mode

```bash
npm run dev
```

### Run normally

```bash
npm start
```

The server runs on port 3000 by default. Configuration is read from environment variables:

| Variable        | Default         | Meaning                                                                        |
| --------------- | --------------- | ------------------------------------------------------------------------------ |
| `PORT`          | `3000`          | HTTP port                                                                      |
| `DATABASE_PATH` | `data/tasks.db` | SQLite file (`:memory:` is also accepted)                                      |
| `LOG_LEVEL`     | `info`          | `debug`, `info`, `warn`, `error`, or `silent` (`debug` shows operation starts) |

On startup the server opens the database, creates the schema, and runs `SELECT 1` before it accepts requests. If this fails, the error is logged and the process exits with code 1. Press `Ctrl+C` (`SIGINT`) or send `SIGTERM` to stop the server gracefully: it stops accepting requests and closes the database.

### Run the static prototype (no database)

```bash
npm run start:prototype
```

The prototype serves the same endpoints from static in-memory data on port 3001 by default. Changes are lost when it stops. See `standards/spec.md`, section 11.

## API Endpoints

| Method | Endpoint                 | Description            |
| ------ | ------------------------ | ---------------------- |
| GET    | `/health`                | Health check           |
| GET    | `/api/tasks`             | List tasks             |
| GET    | `/api/tasks?status=todo` | Filter tasks by status |
| GET    | `/api/tasks/:id`         | Get a task             |
| POST   | `/api/tasks`             | Create a task          |
| PATCH  | `/api/tasks/:id`         | Update a task          |
| DELETE | `/api/tasks/:id`         | Delete a task          |

For task creation, send JSON with a non-empty `title`. The default status is `todo`. A `deadline` must be `null` or an ISO 8601 date such as `2026-12-31` or `2026-12-31T18:30:00Z`. Errors are returned as `{ "error": "<message>" }`; the full list of statuses and messages is in `standards/spec.md`, section 9.

Example request body:

```json
{
  "title": "Complete the lab",
  "description": "Finish the Task Manager API assignment",
  "status": "todo",
  "deadline": null
}
```

## Quality Checks

Run all local quality checks:

```bash
npm run check
```

Performance checks (isolated temporary SQLite data; results are written to `reports/performance/`). Every command exists as a `make` target and as an `npm run` script, so Windows without `make` works too:

| What                                                           | make               | npm                       |
| -------------------------------------------------------------- | ------------------ | ------------------------- |
| Repeatable HTTP load test (20 workers, 5,000 tasks, 3 x 5 s)   | `make load`        | `npm run perf:load`       |
| Same workload with CPU and heap profiles (`*.cpuprofile`)      | `make profile`     | `npm run perf:profile`    |
| 10 / 20 / 40 workers and 20,000 tasks                          | `make scaling`     | `npm run perf:scaling`    |
| SQLite `EXPLAIN QUERY PLAN` and index experiment               | -                  | `npm run perf:plan`       |
| PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` and pool wait (Docker) | `make explain`     | `npm run perf:explain`    |
| Lighthouse (mobile) against the prototype UI (needs Chrome)    | `make lighthouse`  | `npm run perf:lighthouse` |
| Recompute every documented figure and check the documents      | `make perf-verify` | `npm run perf:verify`     |

Pass parameters through npm after `--`, for example `npm run perf:load -- --concurrency=40 --dataset=20000`, or through make variables: `make load LOAD_CONCURRENCY=40 LOAD_DURATION=10 LOAD_DATASET=20000 LOAD_REPETITIONS=3`. For a before/after comparison run both sides interleaved on the same machine (see `reports/performance/README.md`); single runs vary by about 10%. The index/selectivity experiment can also be run by hand: `Get-Content scripts/performance/postgres-explain.sql | docker exec -i <postgres-container> psql -U postgres`.

The service version is available at `GET /version` (`{"version": "...", "sha": "..."}`) and readiness at `GET /health`.

The static prototype serves a small browser UI at `/` (port 3001, `node src/prototypes/static-server.js`); `npm run perf:lighthouse` (or `make lighthouse`) runs Lighthouse against it (needs Chrome). Regenerate the public declaration file with `tsc -p packages/task-repository/tsconfig.json` when changing the TypeScript contract (requires a TypeScript compiler in the development environment).

Individual checks:

```bash
npm run format:check
npm run lint
npm run build
npm run test:smoke
npm test
npm run test:prototype
```

`npm run test:smoke` starts the real server and the static prototype as separate processes (the main application on a temporary database) and checks them over HTTP.

Git hooks run quality checks before commits and pushes. The pre-commit hook has been verified to block a commit when code formatting checks fail. GitHub Actions runs the quality checks in CI.

## Project Structure

```text
src/
  app.js
  bootstrap.js
  container.js
  server.js
  config/
  context/
  controllers/
  errors/
  lifecycle/
  logging/
  middleware/
  prototypes/
  repositories/
    task.repository.js             # backward-compatible factory
    sqlite-task.adapter.js         # SQLite SQL and transactions
    postgres-task.repository.js    # PostgreSQL SQL and transactions
  routes/
  services/
  validation/
packages/
  task-repository/
    package.json
    src/index.js                   # database-agnostic runtime facade
    src/index.ts                   # typed public contract
    types/index.d.ts               # generated declarations
tests/
  helpers/
  unit/
  integration/
  e2e/
  prototypes/
scripts/
  performance/
    load-test.js
    sqlite-plan.js
reports/
  performance/
standards/
  adr/
  spec.md
  definition-of-done.md
  quality-checks.md
  architecture-audit.md
DEFENSE.md
```

## Engineering Standards

The `standards/` directory documents the project's architecture, data model, API behavior, and data update scenarios in `spec.md`. It also contains Architecture Decision Records (ADRs) using the MADR format, a project-specific Definition of Done, quality checks, and an architecture audit. `DEFENSE.md` in the repository root explains the implementation for the assignment defense.

## Development Workflow

Develop changes on feature branches, run local quality checks, push the branch, and open a pull request. Changes should be merged only after the required CI checks pass.

## Project Status

The REST API, SQLite/PostgreSQL data layers with transactions and an early database check at startup, dependency injection through a composition root and database-agnostic TypeScript repository contract, graceful shutdown, request context with structured logging, a global error handler, a static database-free prototype, automated unit, integration, and prototype tests, engineering standards, Git hooks, and the GitHub Actions CI workflow are implemented.

## Pull Request Workflow

1. Create a separate branch for each feature or documentation change.
2. Run `npm run check` before submitting changes.
3. Push the branch to GitHub and open a Pull Request targeting `main`.
4. Review the changes and merge the Pull Request after successful checks.

## Staging

Публічна адреса: https://task-manager-staging-router.asya12052016-020.workers.dev (`/health`, `/version`).
