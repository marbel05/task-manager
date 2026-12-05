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

## 10. Testing, mutation analysis and test audit

> Status of the figures: all numbers in this section come from real runs (`npm run test:all` on Windows and Linux, V8 coverage, Stryker 9.2.0 on Windows). The first Stryker run was done before the `SQLITE_LOCKED` test was added; the score after the fix is an expectation until `make mutation` is repeated.

### 10.1 Implemented test levels

| Level | Location | What it verifies |
| --- | --- | --- |
| Unit | `tests/unit/` | Validation (all branches and boundaries), service (delegation, result contract, logging), controller (HTTP status mapping, `Idempotency-Key` header contract), repository policy (retry limits, which errors are retried, idempotency contract, merge semantics), logger, shutdown, bootstrap, database setup. |
| Integration | `tests/integration/` | Real HTTP through supertest against a real SQLite database: CRUD, status codes (400/404/409/413/500/503), transaction rollback, `SQLITE_BUSY` through a second connection, persistence in a temporary file database, idempotency (replay, conflict, scope, concurrency), log safety. |
| E2E | `tests/e2e/` | A real server process: end-to-end CRUD over HTTP and shutdown on SIGTERM (graceful exit code and log are asserted on POSIX only: Windows has no real SIGTERM). |
| Prototype | `tests/prototypes/` | The static prototype and its independence from the real application. |

Repository unit tests that use a recording fake database check the *policy* (how many attempts, which errors, which arguments reach SQL). Atomicity and rollback are verified only against real SQLite in the integration tests; the fake database is never used as evidence of rollback.

### 10.2 Coverage

Command (through `node scripts/run-jest.js` in this project):

`node scripts/run-jest.js tests/unit --coverage --coverageProvider=v8 --collectCoverageFrom='src/{validation,services,repositories,controllers}/*.js'`

Measured on the unit tests (337 tests) with the V8 coverage provider:

| Module | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| `src/validation/task.validation.js` | 100 % | 100 % | 100 % | 100 % |
| `src/services/task.service.js` | 100 % | 100 % | 100 % | 100 % |
| `src/repositories/task.repository.js` | 100 % | 100 % | 100 % | 100 % |
| `src/controllers/task.controller.js` | 100 % | 100 % | 100 % | 100 % |

`task.validation.js` is the module chosen for exhaustive branch work: every branch of `isValidDeadline`, `validateTaskId`, `validateStatusFilter`, `validateCreateTask` and `validateUpdateTask` has a dedicated positive, negative or boundary case. Line coverage alone is not enough here: a line such as `data.status ?? 'todo'` is fully covered by one test while its `null`, `undefined` and invalid-value branches stay untested, which is why branch coverage is reported separately. 100 % coverage does not mean 100 % verified: the mutation run below found a behaviour that was executed but not asserted (see the `SQLITE_LOCKED` gap).

### 10.3 Mutation testing with Stryker

Stryker 9.2.0, mutated files: `task.validation.js`, `task.service.js`, `task.repository.js`. Test runner: `command` (`node scripts/run-jest.js tests/unit`, 337 unit tests), `coverageAnalysis: off`, reports `reports/mutation/mutation.html` and `reports/mutation/mutation.json`. The built-in Jest runner finds no tests in this ESM project, hence the command runner.

First real run (425 mutants, about 22 minutes), before the added test:

| Module | Killed | Survived | Timeout | Error | No Coverage | Mutation score |
| --- | --- | --- | --- | --- | --- | --- |
| `task.validation.js` | 216 | 3 | 2 | 0 | 0 | 98.64 % |
| `task.service.js` | 58 | 1 | 0 | 0 | 0 | 98.31 % |
| `task.repository.js` | 138 | 3 | 4 | 0 | 0 | 97.93 % |
| **Total** | **412** | **7** | **6** | **0** | **0** | **98.35 %** |

Classification of the 7 survivors (details in `MUTATION_REPORT.md`): 1 real test gap (fixed by a new test), 6 equivalent mutants. After the fix the expected result is 413 killed, 6 survived, score 98.59 %; re-run `make mutation` to confirm.

### 10.4 Test audit: three situations where tests were green but a defect remained

1. **Retrying a write that is not safe to repeat.** An unkeyed `POST` is not idempotent, so after `SQLITE_BUSY` it must not be retried: a retry after an ambiguous failure could create a duplicate task. Before the audit no unit test pinned `retryable: Boolean(idempotencyKey)`. Added: repository policy tests (unkeyed create, update and remove are attempted once and reported as `DatabaseBusyError`; keyed create is retried; attempt and delay limits are enforced).
2. **The `Idempotency-Key` header contract.** The regular expression in the controller (printable ASCII, 1-128 characters) was exercised by one integration case (`has spaces`). Boundaries (128 and 129 characters, empty value, tab, DEL, trailing newline, non-ASCII) were not tested, so widening the limit or accepting a space passed the suite. Added: `tests/unit/task.controller.test.js`.
3. **The persisted request fingerprint.** `request_hash` is the SHA-256 of `JSON.stringify(<validated task>)` and is stored in the database. Changing the property order of the object returned by `validateCreateTask` keeps every test green, because both requests of a test are fingerprinted by the same code, yet in production every record written by an older version would be reported as a payload conflict (HTTP 409). Added: `tests/unit/idempotency-fingerprint.test.js` with pinned JSON and SHA-256 values, plus tests that the fingerprint ignores property order and whitespace and changes with every stored field.

For each of the three, a deliberately injected defect passed the unit tests that existed before the audit and fails the added tests (checked with a throw-away script, not with Stryker, and only for the unit tests that could be executed without SQLite). The injected defects were: an unkeyed create made retryable, a header limit of 129 or an unbounded header, a header that accepts a space, and a different property order in the validated task.

### 10.5 Limitations of the testing approach

1. Mutation testing runs only the unit tests; behaviour that is verified only by integration tests (real rollback, lock contention) is invisible to Stryker and may show up as surviving or uncovered mutants in `task.repository.js`.
2. Equivalent mutants cannot be eliminated automatically and the mutation score therefore cannot reach 100 %.
3. `SQLITE_BUSY` is reproduced with a second connection and a short busy timeout; real contention timing, multiple processes and disk errors are not simulated.
4. Request-level concurrency is tested in a single Node.js process; SQLite serializes writers, so races between several server processes are not covered.
5. The static prototype is checked for independence and basic behaviour, not for visual correctness.
6. The tests do not check performance or large data volumes.

### 10.6 Commands

```sh
make test       # installs dependencies when needed; runs unit, integration, e2e and prototype tests
make mutation   # installs Stryker when needed; runs mutation testing; writes reports/mutation/mutation.html and .json
make verify     # format check, lint, build, smoke test, all tests
```

To reproduce the mutation run on a fresh clone: `git clone <repo> && cd task-manager && make mutation`, then open `reports/mutation/mutation.html`. To keep Stryker as a permanent dependency run `npm install -D @stryker-mutator/core@9.2.0` and commit `package.json` and `package-lock.json`.

## 11. CI/CD, merge policy and zero-downtime migrations

**CI (`quality / required`).** Prettier, ESLint, build, unit, integration, e2e, smoke, prototype, PostgreSQL tests (ephemeral service container), Conventional Commits (PR title, every PR commit, direct push), shell syntax, Docker build. Branch protection on `main` requires this check, a PR, an up-to-date branch, and blocks force pushes; merge commits are disabled. Tool choices: ADR 0007, 0008, 0009.

**CD.** A push to `main` with green CI triggers CD for the exact tested SHA: immutable image in GHCR, deployment to the inactive Render service, then a Cloudflare Worker switches public traffic only after `/health` is ok and `/version` returns the release SHA. The old slot keeps serving until then and stays for rollback. Staging is public through the Worker URL.

**/version.** `GET /version` returns `{"version":"<sha>","sha":"<sha>"}` (`APP_VERSION` = commit SHA). Task 5 can compare it with the commit it expects.

**Access boundaries.** CI has only an ephemeral Postgres and no secrets. CD never connects to a database; it hands `DATABASE_URL` to Render as a service environment variable. No SSH anywhere. Data migrations, seed and indexes are run by an operator from a trusted machine (`npm run migrate:data`, `npm run seed`, `npm run db:indexes`), never by a GitHub runner. `tests/unit/ci-boundaries.test.js` guards this.

**Migrations.** Structural (blocking, short) migrations run at container start, with the same code on staging and prod, so a staging success predicts prod. Data updates (`npm run migrate:data`), seed (`npm run seed`) and `CREATE INDEX CONCURRENTLY` (`npm run db:indexes`) are separate explicit operations, so a long index build cannot create a timeout, crash, restart loop. Schema changes follow expand-contract so the blue and green versions work against the same schema.

**Audit.** `node scripts/audit-ci.js` breaks formatting, lint, build, a business rule and a commit message on purpose; each check exits non-zero. Evidence: `AUDIT_CI.md`, including the red pull request on GitHub.

