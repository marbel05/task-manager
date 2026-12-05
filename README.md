# Task Manager API

A REST API for creating, viewing, updating, filtering, and deleting tasks. The project demonstrates a modular application architecture, automated testing, engineering standards, and continuous integration.

## Technology Stack

- JavaScript ES Modules
- Node.js 24
- Express 5
- SQLite with better-sqlite3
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
    database.js
  context/
    request-context.js
  controllers/
    task.controller.js
  errors/
    app-errors.js
  lifecycle/
    listen.js
    shutdown.js
  logging/
    logger.js
  middleware/
    error-handler.js
    request-context.js
    request-logger.js
  prototypes/
    in-memory-task-repository.js
    static-app.js
    static-server.js
    static-tasks.js
  routes/
    task.routes.js
  services/
    task.service.js
  repositories/
    task.repository.js
  validation/
    task.validation.js
tests/
  helpers/
  unit/
  integration/
  prototypes/
DEFENSE.md
standards/
  adr/
  spec.md
  definition-of-done.md
  quality-checks.md
  architecture-audit.md
```

## Engineering Standards

The `standards/` directory documents the project's architecture, data model, API behavior, and data update scenarios in `spec.md`. It also contains Architecture Decision Records (ADRs) using the MADR format, a project-specific Definition of Done, quality checks, and an architecture audit. `DEFENSE.md` in the repository root explains the implementation for the assignment defense.

## Development Workflow

Develop changes on feature branches, run local quality checks, push the branch, and open a pull request. Changes should be merged only after the required CI checks pass.

## Project Status

The REST API, SQLite data layer with transactions and an early database check at startup, dependency injection through a composition root, graceful shutdown, request context with structured logging, a global error handler, a static database-free prototype, automated unit, integration, and prototype tests, engineering standards, Git hooks, and the GitHub Actions CI workflow are implemented.

## Pull Request Workflow

1. Create a separate branch for each feature or documentation change.
2. Run `npm run check` before submitting changes.
3. Push the branch to GitHub and open a Pull Request targeting `main`.
4. Review the changes and merge the Pull Request after successful checks.

## Staging

Публічна адреса: https://task-manager-staging-router.asya12052016-020.workers.dev (`/health`, `/version`).
