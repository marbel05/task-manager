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

Performance (also `make load`, `make profile`, `make scaling`, `make explain`, `make perf-verify`):

```sh
npm run perf:load
npm run perf:profile
npm run perf:scaling
npm run perf:explain   # needs Docker
npm run perf:verify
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


## 12. Performance audit and modular repository extraction

### 12.1 What was measured and how

The production service is a REST API, so the frontend part is measured on a one-file browser UI served by the static prototype (`src/prototypes/ui/index.html`): Lighthouse 12 mobile (Performance/Accessibility/Best Practices/SEO all 100; FCP 0.6 s, LCP 0.8 s, TBT 0 ms, CLS 0; only finding: no text compression, 6 KiB), plus sandbox web vitals (FCP/LCP 316 ms, CLS 0, blocking time 30 ms at 5 tasks, 490 ms at 5,000 tasks, no render at 20,000; the unpaginated list is the problem, together with missing text compression). The service itself is measured server-side: HTTP latency percentiles, throughput, repository database-call duration, CPU time, RSS/heap and event-loop delay. The load generator (`scripts/performance/load-test.js`) starts the real Express application against a temporary SQLite database with 5,000 seeded tasks and drives it with 20 workers over loopback. The workload (spec section 19) is a fixed mix: full list 28.6%, status filter 14.3%, get-by-ID 14.3%, create/update/delete 14.3% each. It never opens `data/tasks.db`.

Baseline = clean `git worktree` of `bc06689` (before the extraction) plus the same load script; after = the working copy with `packages/task-repository`. Authoritative runs are on the required runtime, Node.js 24.14.0: baseline and after **interleaved** (3 rounds x 3 repetitions x 5 s each, 9 runs per side) under the High performance power plan. `make load` / `npm run perf:load` reproduces a run, `make profile` / `npm run perf:profile` adds CPU and heap profiles, `npm run perf:explain` measures PostgreSQL, `npm run perf:verify` recomputes every number in the documents from the raw JSON.

### 12.2 Results (Node.js 24, mean ± sample standard deviation of 9 runs)

| Metric | Baseline | After | Change | Permutation p |
| --- | ---: | ---: | ---: | ---: |
| RPS | 357.30 ± 37.36 | 349.20 ± 39.35 | -2.3% | 0.65 |
| p50 (ms) | 56.42 ± 5.98 | 57.55 ± 6.85 | +2.0% | 0.71 |
| p95 (ms) | 76.47 ± 9.78 | 79.86 ± 11.55 | +4.4% | 0.51 |
| p99 (ms) | 91.56 ± 22.49 | 94.00 ± 18.75 | +2.7% | 0.80 |
| CPU time per 5 s run | 5,008 ± 484 ms | 4,739 ± 385 ms | -5.4% | 0.21 |
| RSS after run | 261.78 ± 44.28 MiB | 282.10 ± 31.09 MiB | +7.8% | 0.26 |
| Peak heap | 66.11 ± 3.03 MiB | 65.12 ± 2.10 MiB | -1.5% | 0.42 |
| Errors | 0 | 0 | - | - |

**No performance claim.** The extraction is behaviour-preserving (same SQL), and the Node.js 24 data show no difference (every p-value is above 0.2; run-to-run spread is about 10%). The first-pass Node.js 22 numbers (RPS 192.07 before and 226.73 after, p95 189.24 and 124.27 ms) suggested +18% RPS; **that was not reproduced** and was noise from run order and a shared machine. I kept those first-pass reports as history and said so rather than reporting the better-looking result. The first Node.js 24 attempt under the Balanced power plan varied by a factor of two between identical repetitions (95 to 196 RPS), which is why the authoritative set was re-run interleaved under High performance. Also visible: repetition 1 of each three-run report is about 12% slower (JIT warm-up), so single runs cannot resolve small differences.

### 12.3 Where the time goes (CPU versus waiting) and TOP-3 bottlenecks

- CPU is 94% to 99% of one core, so the service is CPU-bound on one thread, not waiting for disk or network. The repository's synchronous database calls occupy 49.3% (baseline) to 51.3% (after) of wall time; `findAll` alone is 45.8% of that database time.
- Every endpoint shows 53 to 62 ms mean latency, even get-by-ID whose database call takes 0.07 ms. So latency is queueing for the event loop, not database time (Little's law: 20 workers / 56.3 ms = 355 RPS, measured 357). The load client shares the process and inflates this, which I state as a limitation.

TOP-3, with the evidence for each:

1. **Unbounded list/filter in the repository.** PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)`: `list` 0.61 ms at 5,000 rows and 2.38 ms at 20,000 (3.9x for 4x rows), status filter 0.54 to 2.19 ms (4.1x); get-by-ID and writes grow only 1.2x to 1.6x. SQLite (first pass) showed the same: `findAll` 2.66 to 11.04 ms. The API has no pagination.
2. **Single event-loop thread saturated by synchronous work** (the CPU/queueing evidence above); throughput did not rise from 20 to 40 workers in the first pass while p95 and event-loop delay did.
3. **Write-path stalls on the synchronous SQLite driver.** The slowest write p95 is 1.7 to 2.3 ms in 11 of 18 runs and 11.4 to 13.6 ms in 7 of 18, on both sides (host WAL sync, not the code under test); each stall blocks all requests. Express JSON serialization (14.7% of the Node.js 22 profile samples, 14.6% after extraction) is a secondary cost.

### 12.3.1 Database analysis (indexes, row counts, EXPLAIN)

PostgreSQL 16.15, median of 7 `EXPLAIN (ANALYZE, BUFFERS)` runs, fully cached sandbox server (plan shapes and growth are valid, absolute times are not production numbers). Row counts 5,000 and 20,000 tasks, evenly split over three statuses; at 20,000 rows the table is 1,704 kB, `idx_tasks_status_id` 688 kB and the primary key 456 kB. List and filter use a backward scan of `tasks_pkey` (83 to 324 buffers); get-by-ID is a 6-buffer primary-key lookup.

The managed index `idx_tasks_status_id` is **not used** for evenly distributed statuses (3.27 to 3.66 ms with it present, 3.24 to 3.77 ms with index scans disabled). For a rare status (1% of rows) it is used (bitmap index scan) and is about 4.6x faster, 0.29 to 0.38 ms versus 1.64 to 1.77 ms. For a dominant status (94%) nothing helps (4.2 to 4.5 ms). **Decision:** keep the index, add none (ADR 0012); the real fix for list cost is pagination, which is an API change. On SQLite `EXPLAIN QUERY PLAN` shows `SCAN tasks` for list and filter; a temporary status index made a 500-query batch slower, 568.19 ms to 660.07 ms (mean of three runs; 16.2% slower), so none was added there. The skew assumption (rare statuses in a long-lived list) is untested on production data.

### 12.4 Library extraction and DI

The repository boundary is now extracted into `packages/task-repository/`:

- `src/index.js` validates the injected adapter and owns common sync/async operation timing and logging;
- `src/index.ts` defines the TypeScript public contract;
- `types/index.d.ts` contains the generated declarations;
- `package.json` exposes runtime and type entry points.

`src/container.js` is the composition root. It chooses the SQLite or PostgreSQL adapter and injects the adapter and logger into the library. The library does not import or construct a database driver, connection, or concrete adapter. SQL and transactions remain in `src/repositories/sqlite-task.adapter.js` and `src/repositories/postgres-task.repository.js`; SQLite retry policy stays in the SQLite adapter. The old `src/repositories/task.repository.js` factory remains as a compatibility wrapper.

The public contract describes task records, inputs, updates, statuses, create options/results, adapter methods, and the injected logger port. It supports synchronous SQLite and asynchronous PostgreSQL results without converting the whole application to TypeScript. Type declarations were generated with the locally available TypeScript 5.8.3 compiler; TypeScript was not added to package dependencies because registry access was unavailable.

### 12.5 Verification and limitations

Executed on Node.js 24.14.0 (Windows): `npm ci`, `npm run format:check`, `npm run lint`, `npm run build` (43 files), `npm run test:smoke`, `npm test` (28 suites passed and 1 skipped, 489 tests passed and 8 skipped; the skipped suite is the POSIX-only blue-green script test, skipped on Windows by design), `npm run test:prototype` (26 tests). Each document figure is recomputed from the raw reports by `npm run perf:verify`.

Limitations, stated plainly:

- The load generator and the server share one Node.js process, so CPU and queueing include client work; no network is involved.
- The A/B comparison has 9 runs per side with about 10% spread; it can show that no difference larger than roughly 15% exists, not that the two are identical.
- The PostgreSQL plans come from a cached local server, not the hosted database; a Docker PostgreSQL 16.16 run (`npm run perf:explain`) confirmed the plan shapes, and the pool wait (50 clients on a pool of 10: p50 47.86 ms, p95 69.87 ms) is synthetic, so it shows pool queueing only, not application latency. Scaling under High performance (steady-state repetitions 2 and 3): 10, 20 and 40 workers give 388.3, 397.1 and 385.0 RPS with mean latency 25.7, 50.2 and 103.3 ms, i.e. saturation of one thread (Little's law); with 20,000 tasks throughput falls to 119.6 RPS (-69%) and `findAll` rises 4.0x (1.49 to 5.87 ms). Repetition 1 of each run is slower (warm-up).
- The sandbox web vitals are not Lighthouse scores (emulated mobile profile, mock API); the real Lighthouse run (100/100/100/100) was made on a 5-task list, so it says nothing about large lists; that is what the sandbox table covers. `npm ci` reports 23 known dependency vulnerabilities (1 critical); not addressed in this audit.

No changes were pushed to GitHub by the audit itself; the branch `feat/performance-audit-final` is prepared for a pull request.
