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

`tasks` stores task data. `idempotency_records` stores `(user_id, idempotency_key)`, SHA-256 payload hash, exact JSON task response, task reference and timestamp. The composite unique constraint is the final concurrency guard. Indexes support uniqueness, timestamp-based maintenance and task lookup. `createDatabase()` applies the local SQLite schema idempotently before the server starts. Hosted PostgreSQL schema is maintained by the structural/data migration runners described below; PostgreSQL migrations do not replace or delete the local SQLite file.

Unkeyed create and update use `BEGIN IMMEDIATE` repository transactions. Keyed create performs key lookup, task insert/read-back and idempotency result insert in the same transaction. Any thrown error rolls back the entire transaction. A key/payload mismatch returns 409 without inserting another task. The record is retained after task deletion so the original create response remains replayable.

Hosted PostgreSQL structural migrations are versioned in `schema_migrations`; data migrations are versioned separately in `data_migrations`. Both runners use SHA-256 checksums, transactions, and advisory locks. Structural migrations run at PostgreSQL startup; data migrations are explicitly invoked. Seed and `CREATE INDEX CONCURRENTLY` are separate operations. Local SQLite continues to create its schema on open.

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
3. **No idempotency expiry:** replay is durable, but idempotency records grow indefinitely and need a retention policy as usage increases.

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

Historical verification note: the first audit snapshot used Node.js 22.16.0 although the project requires Node.js 24. The third audit pass below re-ran the verification, the tests and the benchmarks on Node.js 24.14.0 and measured PostgreSQL plans; where an earlier section contradicts it, the third pass is current.

## Performance audit and repository library extraction (2026-12-06)

### Audit scope and environment

- Audited archive branch: `main`; HEAD: `bc06689` (`docs: add audit evidence and staging url (#18)`). Initial `git status` was clean.
- The archive includes a populated ignored `data/tasks.db`; it was not opened, modified, or used for performance tests. Every benchmark creates and removes its own temporary database.
- Project engine requirement: Node.js `>=24 <25`. The available runtime for this local audit was Node.js `v22.16.0` / npm `10.9.2`. The runtime mismatch is a limitation; the same local runtime was used for before/after comparisons.
- `npm ci` could not complete because registry DNS resolution returned `EAI_AGAIN`. The archive's dependency snapshot was restored and used for tests. No dependency manifest or lockfile change was made.
- (First pass) No frontend existed: the application was an Express REST API. A browser UI was added in the third pass.
- No local PostgreSQL server, `psql`, Docker, or `DATABASE_URL` was available. PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)`, pool-wait measurements and the local PostgreSQL smoke test could not be run. PostgreSQL-specific checks remain in the existing CI workflow.

### Methodology

`make load` starts the real Express app with an isolated temporary SQLite file and 5,000 pre-seeded tasks by default. The workload covers full list, status filter, get-by-ID, create, update and delete. Writes create a temporary task, patch it and delete it. The same workload parameters are used for baseline and after-extraction runs: 20 concurrent workers, 5 seconds, 5,000 records, 3 repetitions. The baseline was executed from clean Git `HEAD` (`bc06689`) using the same load script and logging instrumentation copied into a temporary baseline checkout. The final implementation was tested in the working copy.

`make profile LOAD_DURATION=8` enables Node.js CPU and heap profiling. `scripts/performance/sqlite-plan.js` runs `EXPLAIN QUERY PLAN` and an isolated index experiment on an in-memory SQLite database. Each run stores response latency percentiles, RPS, error count, per-operation latency, repository operation duration, process CPU, RSS/heap and event-loop delay. The server and HTTP load client share one process, so CPU time includes both; loopback network time is not separately isolated.

### BASELINE and post-extraction comparison (first pass, Node.js 22.16.0; superseded by the third pass)

The table reports the arithmetic mean of three repeated 20-worker runs. Latencies are milliseconds; CPU is process CPU time over the five-second test; memory is RSS after the run (values labelled MB are MiB, i.e. bytes / 1,048,576). `Errors` is the sum across all three repetitions.

| Metric               |    Before |     After | Observed change |
| -------------------- | --------: | --------: | --------------: |
| RPS                  |    192.07 |    226.73 |          +18.0% |
| Mean response        |    103.57 |     88.08 |          -15.0% |
| p50                  |     91.55 |     83.90 |           -8.4% |
| p95                  |    189.24 |    124.27 |          -34.3% |
| p99                  |    285.67 |    208.69 |          -26.9% |
| CPU time             |  5,001 ms |  5,167 ms |           +3.3% |
| RSS after run        | 175.53 MB | 194.01 MB |          +10.5% |
| Peak heap            |  51.23 MB |  53.53 MB |           +4.5% |
| Errors               |         0 |         0 |       no change |
| Event-loop delay p95 |  87.26 ms |  65.09 ms |          -25.4% |

The observed RPS/latency values are better in the after sample, but this is not evidence that the extraction caused a performance improvement: the extraction deliberately preserves the SQL and business behavior, CPU time and memory did not decrease, and the shared execution environment/runtime are not a controlled production benchmark. The honest conclusion is that no optimization was introduced or causally demonstrated. The extraction is an architectural improvement; treat the observed throughput/latency delta as an experimental result requiring confirmation on Node.js 24 and a controlled host.

### Dataset and concurrency scaling

Final implementation, 5-second runs, 5,000 records:

| Concurrent workers | Mean RPS |  Mean p95 | Mean event-loop p95 | Errors |
| -----------------: | -------: | --------: | ------------------: | -----: |
|                 10 |   217.16 |  80.95 ms |            46.15 ms |      0 |
|                 20 |   226.73 | 124.27 ms |            65.09 ms |      0 |
|                 40 |   215.03 | 337.92 ms |           124.17 ms |      0 |

Increasing concurrency from 20 to 40 did not increase throughput materially, while tail latency and event-loop delay rose. This is consistent with a single Node event loop doing synchronous SQLite work and serializing large responses.

Dataset growth at 10 workers:

| Dataset | Mean RPS |  Mean p95 | Mean `findAll` duration | Errors |
| ------: | -------: | --------: | ----------------------: | -----: |
|   5,000 |   217.16 |  80.95 ms |                 2.66 ms |      0 |
|  20,000 |    68.37 | 305.33 ms |                11.04 ms |      0 |

A fourfold increase in task count reduced measured throughput by about 68.5%; `findAll` mean duration increased about 4.1 times. The API has no pagination, so full-list retrieval and response serialization scale with the number of returned records.

### TOP-3 bottlenecks (first pass, Node.js 22.16.0 profile; revised in the third pass)

1. **Full-list materialization in the repository.** The baseline CPU profile attributes 23.6% of sampled ticks (self time) to the repository's SQLite execution frame, which includes native `better-sqlite3` statement execution and row materialization, compared with 23.5% in the final profile. The profile cannot separate list, status filter and get-by-ID inside that frame, so attributing it to the full-list query is an inference supported by the 20,000-record scaling run. At 20,000 records, mean `findAll` duration rose to approximately 11 ms. The API returns all rows and has no pagination.
2. **HTTP JSON serialization of the full result.** Express `stringify` accounts for 14.7% of baseline profile samples and 14.6% after extraction. This remains in the HTTP response path; moving the repository contract cannot eliminate response serialization.
3. **Synchronous SQLite work and event-loop blocking.** SQLite transaction frames account for approximately 9–10% of sampled CPU ticks. At 40 workers, mean event-loop delay p95 was approximately 124 ms and mean HTTP p95 approximately 338 ms, with throughput near the 20-worker result. This is a concurrency ceiling of the current single-process synchronous adapter, not a connection-pool issue.

### Database query plan and index decision

The reproducible report is `reports/performance/sqlite-query-plan.json` (SQLite 3.53.4, isolated 5,000-row database). Without an index:

- full list: `SCAN tasks`;
- status filter: `SCAN tasks`;
- get by ID: `SEARCH tasks USING INTEGER PRIMARY KEY (rowid=?)`.

A temporary `(status, id DESC)` index was created only inside the in-memory experiment. It changed the status plan to index search, but the mean of three 500-iteration full-row query runs increased from 568.19 ms to 660.07 ms (about 16.2% slower; each figure is the wall time of a 500-query batch, so about 1.14 ms versus 1.32 ms per query). Earlier drafts of `standards/spec.md` quoted about 579 ms and 680 ms; the stored report does not reproduce those values (per-run values: 572.17, 576.14, 556.26 ms without and 652.75, 658.00, 669.47 ms with the index). The temporary database was discarded and no SQLite index was added. This avoids an unsubstantiated index change. PostgreSQL's separately managed `idx_tasks_status_id` remains unchanged.

### Extracted module and Dependency Injection

The extracted module is the database-agnostic repository library at `packages/task-repository/`:

- `src/index.js` validates an injected adapter, exposes a stable facade, and owns cross-adapter timing/logging for sync and async results;
- `src/index.ts` defines the typed public contract;
- `types/index.d.ts` is generated from the TypeScript contract;
- `package.json` declares the runtime and type entry points.

`src/container.js` is the composition root. It chooses `createSqliteTaskRepository` or `createPostgresTaskRepository` and injects that adapter plus the logger into the library. SQL, transactions and SQLite-specific retry handling remain in the concrete adapters. The library has no imports of `better-sqlite3`, `pg`, `src/config/database.js`, or concrete adapters. `src/repositories/task.repository.js` remains as a backward-compatible factory for existing callers/tests.

The TypeScript declaration was generated and checked with TypeScript 5.8.3 available in the environment. TypeScript is not added to the root dependency manifest because package registry access failed; regenerating the declaration requires a TypeScript compiler (`tsc`) to be installed in the development environment. Runtime remains JavaScript and does not require TypeScript.

### Verification

The results in this section were recorded in the first audit pass on Node.js 22.16.0 and were not re-executed in the second pass (see the re-verification section below: dependencies could not be installed).

- `npm run check`: passed after the extraction (Prettier, ESLint, build, 19 unit suites / 365 tests, 6 integration suites / 102 tests, 1 E2E suite / 4 tests, smoke tests for main app and prototype, 3 prototype suites / 26 tests).
- `tsc -p packages/task-repository/tsconfig.json`: passed with the locally available TypeScript 5.8.3 compiler.
- `make load`: passed for 10, 20 and 40 concurrent workers; also passed for a 20,000-row dataset; all reported zero HTTP errors.
- `make profile LOAD_DURATION=8`: passed and generated CPU/heap profiles.
- `node scripts/performance/sqlite-plan.js`: passed and saved the query-plan/index experiment.
- `/version`: checked separately against a temporary local application; HTTP 200 returned `{ "version": "development", "sha": "development" }`.
- PostgreSQL local integration, Docker image build and Node 24 validation remain unavailable in this execution environment.

The previous audit text referred to a `VALIDATION_REPORT.md` file that is not present in this archive. This updated audit and the reproducible artifacts under `reports/performance/` are the current evidence for this task.

## Second audit pass: re-verification (2026-12-06)

This pass re-checked the documented figures against the primary reports and re-checked the architecture. It deliberately did not rewrite the implementation, tests, ADRs, CI/CD, endpoints or earlier measurement files.

### Environment and what could not be run

- A real Node.js `v24.21.0` (linux-x64) was available and was used for everything that was executed in this pass. The system `node` was `v22.23.5`.
- `npm ci` failed: `registry.npmjs.org` was unreachable (`ENOTFOUND`) and no local package cache exists. No dependency (`express`, `better-sqlite3`, `pg`, `jest`, `eslint`, `prettier`) could be installed, so `npm run format:check`, `lint`, `test:smoke`, `test`, `test:prototype`, the integration/E2E suites, `make load` and `make profile` were **not executed** in this pass.
- No Docker, PostgreSQL server or `psql` was available, so PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` and pool-wait measurements were **not executed**.
- Consequently, at the time of this second pass there was no Node.js 24 baseline/after benchmark, and every load, latency, CPU, memory and profile figure in the sections above came from Node.js v22.16.0. The third pass supplies the Node.js 24 benchmark.
- The load generator and server still share one Node.js process. Separating them into two processes was not implemented, because the change cannot be validated without the project's dependencies; the limitation described in the methodology above therefore remains.

### What was executed on Node.js 24.21.0

- `npm run build` (syntax check of the 41 JavaScript files in `src`, `packages`, `scripts`, `deploy`): passed.
- `tsc -p packages/task-repository/tsconfig.json` with TypeScript 6.0.3 into a temporary directory: succeeded, and the generated declaration equals the committed `types/index.d.ts` apart from Prettier formatting. The first pass used TypeScript 5.8.3; this pass used 6.0.3 and did not re-test 5.8.3.
- Ad-hoc runtime check of `createTaskRepository` (not added as a repository test, because `tests/unit/task-repository-library.test.js` already covers the library): 11 assertions passed (synchronous and asynchronous adapters, error propagation and logging for both, rejection of missing adapter, logger or method, frozen facade, `durationMs` logging, no `import`/`require` in the library).
- `node scripts/performance/verify-reports.js`: recomputes every documented figure from the primary JSON reports and CPU profiles and checks the three documents. Output: `reports/performance/reconciliation-2026-12-06.json`.

### Corrections made to the documentation

- `standards/spec.md` quoted about 579 ms and 680 ms for the SQLite index experiment. The primary report supports 568.19 ms and 660.07 ms (3 runs of 500 queries; the stored means equal the recomputed means). `spec.md` now matches `architecture-audit.md` and `DEFENSE.md`.
- The event-loop delay change in the before/after table was −13.9%; the stored runs give 87.26 ms to 65.09 ms, which is −25.4%. Corrected.
- CPU profile shares were recomputed from the raw `.cpuprofile` files: SQLite execution frame 23.6% (baseline) and 23.5% (after), Express `stringify` 14.7% and 14.6%, `sqliteTransaction` 9.1% and 9.4%. Earlier text said 23.5%/23.3% and 14.7%/14.5%. The SQLite frame covers all retryable read operations, not only the list query.
- Memory values labelled MB are MiB.
- All other figures in the comparison, scaling and 20,000-record tables were reproduced exactly from the primary reports.

### Variability of the before/after comparison

Three runs per side, mean ± sample standard deviation (individual runs in the reconciliation file):

- RPS: 192.07 ± 9.26 before, 226.73 ± 15.85 after.
- p95: 189.24 ± 52.56 ms before, 124.27 ± 9.14 ms after. p99: 285.67 ± 63.91 ms before, 208.69 ± 135.37 ms after; one after-run reached 365 ms, above the worst baseline run (356.99 ms).
- CPU time: 5,001 ± 239 ms before, 5,167 ± 110 ms after. Event-loop p95: 87.26 ± 21.04 ms before, 65.09 ± 1.99 ms after.

With n = 3, no significance test and baseline and after executed minutes apart in different processes, order and time-of-run effects cannot be excluded. The conclusion is unchanged: no performance improvement is claimed, and moving the repository into `packages/task-repository/` is an architectural isolation, not an automatic optimization.

### Static PostgreSQL findings (not measured)

- The status filter uses `SELECT * FROM tasks WHERE status=$1 ORDER BY id DESC` and the managed index `idx_tasks_status_id ON tasks(status, id DESC)`, the same definition as the SQLite experiment that was slower. The effect on PostgreSQL is unknown; `status` has three values, so a sequential scan may be chosen for a large share of rows. This is a hypothesis to test with `EXPLAIN (ANALYZE, BUFFERS)`, not a result, and no index was added or removed.
- The pool is created with `max = DB_POOL_MAX` (default 10) and no `connectionTimeoutMillis`, so `pg` waits for a free connection without a limit. `create` and `update` hold a dedicated client for `BEGIN`/`COMMIT` round trips, while `findAll`, `findById` and `remove` use `pool.query`. Pool wait has not been measured and the pool configuration was not changed.
- `scripts/performance/postgres-explain.js` measures the six operations with `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` (planning/execution time, estimated vs. actual rows, scan type, buffer hits and reads), compares the status filter with and without the existing index in a scratch schema, and measures pool wait. It requires `PG_EXPLAIN_URL` and `PG_EXPLAIN_CONFIRM_DISPOSABLE=yes`, never reads `DATABASE_URL`, rolls back every data-changing statement and drops its schema. It was syntax-checked and its refusal guard verified, but it has **not** been run against a database.

### Architecture and Dependency Injection review

- `packages/task-repository/src/index.js` has no imports; the only wiring to `better-sqlite3`, `pg` and concrete adapters is in `src/container.js` (and the backward-compatible `src/repositories/task.repository.js`). The adapter and logger are validated at construction, and synchronous and asynchronous adapters are both supported.
- Compared with the original, `container.js` still passes no `retry` option (the original did not either), and the PostgreSQL adapter no longer takes a `logger` because timing and logging moved into the library. The compatibility factory still passes a `logger` that the PostgreSQL adapter ignores. No defect was found, so no code or test was changed.

### Requirements that remained open after the second pass

Each item is resolved or re-stated in the third pass below: the Node.js 24 benchmark and full test run (done), the separate-process load generator (still open), and PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` and pool wait (both done; the pool-wait measurement is synthetic).

## Third audit pass: Node.js 24 benchmark, PostgreSQL plans, bottleneck localisation (2026-12-06)

### Environment

- Node.js v24.14.0 on Windows, `npm ci` completed (443 packages), PowerShell session recorded in the audit log. Power plan switched from Balanced to High performance before the authoritative runs (see below). Baseline is a `git worktree` of `bc06689` with only `scripts/performance/` copied in.
- Executed and passing on Node.js 24.14.0: `npm run format:check`, `npm run lint`, `npm run build` (43 JavaScript files), `npm run test:smoke` (main application and static prototype), `npm test` (28 suites passed, 1 skipped; 489 tests passed, 8 skipped) and `npm run test:prototype` (3 suites, 26 tests). The skipped suite is the POSIX-only blue-green deployment script test, skipped on Windows by design (`describe.skip` when `process.platform === 'win32'`); it runs in Linux CI.
- PostgreSQL 16.15 (local server, cloud sandbox, Linux, 2 vCPU) was used for `EXPLAIN (ANALYZE, BUFFERS)`. `npm run perf:explain` then repeated the measurement on PostgreSQL 16.16 in Docker on the Windows machine (`postgres-explain-2026-12-08T16-19-40.572Z.json`) with the same plan shapes, and added the pool-wait measurement.
- `npm ci` reported 23 known vulnerabilities in the dependency tree (21 moderate, 1 high, 1 critical). They were not investigated in this pass; `npm run audit:ci` and `npm audit` are the follow-up.

### Methodology correction: power plan and interleaving

The first Node.js 24 runs (Balanced power plan) were not reproducible: three identical repetitions gave 95.49, 96.09 and 196.11 RPS (baseline) and 177.82, 116.19 and 96.98 RPS (after). After switching to High performance, baseline and after were run **interleaved** in three rounds of three repetitions, so that thermal and background drift hits both sides equally. The Balanced-plan files are kept (`baseline-node24-*`, `after-node24-*`, `after-node24-c10-*`, `after-node24-c40-*`, `after-node24-20k-*`) as evidence of that variance but are not used for any conclusion.

### BASELINE versus after, Node.js 24 (9 runs per side)

| Metric                |       Baseline | After (library) | Change | Permutation p |
| --------------------- | -------------: | --------------: | -----: | ------------: |
| RPS                   | 357.30 ± 37.36 |  349.20 ± 39.35 |  -2.3% |          0.65 |
| p50 (ms)              |   56.42 ± 5.98 |    57.55 ± 6.85 |  +2.0% |          0.71 |
| p95 (ms)              |   76.47 ± 9.78 |   79.86 ± 11.55 |  +4.4% |          0.51 |
| p99 (ms)              |  91.56 ± 22.49 |   94.00 ± 18.75 |  +2.7% |          0.80 |
| CPU time (ms per 5 s) |    5,008 ± 484 |     4,739 ± 385 |  -5.4% |          0.21 |
| RSS after run (MiB)   | 261.78 ± 44.28 |  282.10 ± 31.09 |  +7.8% |          0.26 |
| Peak heap (MiB)       |   66.11 ± 3.03 |    65.12 ± 2.10 |  -1.5% |          0.42 |
| Errors                |              0 |               0 |      - |             - |

The earlier first-pass improvement on Node.js 22 (+18.0% RPS, -34.3% p95) is **not reproduced**. With an exact permutation test over all 48,620 splits, no metric differs at any conventional significance level. The extraction is performance-neutral, which is what a behaviour-preserving refactoring should be; the first-pass delta was noise. Full table, per-repetition values and the warm-up effect (repetition 1 is about 12% slower) are in `standards/spec.md` section 19 and `reports/performance/reconciliation-2026-12-06.json`.

### TOP-3 bottlenecks (revised with Node.js 24 and PostgreSQL data)

1. **Unbounded full-list and filter reads in the repository (cost grows with data).** `findAll` is 45.8% of repository database time and the PostgreSQL plans grow linearly: `list` 0.61 ms at 5,000 rows to 2.38 ms at 20,000 (3.9x for 4x rows), status filter 0.54 to 2.19 ms (4.1x), while get-by-ID and writes grow only 1.2x to 1.6x. The first-pass SQLite run showed the same (`findAll` 2.66 to 11.04 ms, throughput -68.5%). Remedy: pagination (ADR 0012).
2. **Single event-loop thread saturated by synchronous work.** CPU is 94% to 99% of one core; the repository's synchronous database calls occupy 49.3% (baseline) to 51.3% (after) of wall time; every endpoint, including get-by-ID with a 0.07 ms database call, shows 53 to 62 ms mean latency, i.e. latency is queueing for the event loop (Little's law: 20 / 0.0563 s = 355 RPS versus 357 measured). The database is not a waiting resource here, the thread is. Caveat: the load generator shares the process and inflates CPU and queueing.
3. **Write-path stalls on the synchronous SQLite driver.** The slowest write p95 is 1.7 to 2.3 ms in 11 of 18 runs and 11.4 to 13.6 ms in 7 of 18 runs, on both baseline and after (p = 0.31), so it is a host effect (WAL file sync). Each stall blocks every other request. The first-pass Express JSON serialization cost (14.7% of Node.js 22 profile samples) remains a secondary contributor.

The most vulnerable module is therefore the task repository: it owns all database calls (about half of the busy thread), it is the only code whose cost scales with data volume, and it already has two backends, so a clean dependency-injected boundary is where a different adapter, pagination or an asynchronous driver can be introduced without touching controllers or services.

### Database analysis

- PostgreSQL plans, row counts, sizes and growth factors: `standards/spec.md` section 19 and `reports/performance/postgres-explain-pg16-2026-12-06.json` (5,000 and 20,000 rows, median of 7).
- Status index: with evenly distributed statuses `idx_tasks_status_id` is **not used**; with a rare status (1%) it gives about 4.6x (0.29 to 0.38 ms versus 1.64 to 1.77 ms). Decision: keep it, add nothing (ADR 0012). The earlier hypothesis in this document ("a sequential scan may be chosen for a large share of rows") is partly confirmed: the planner chose a primary-key backward scan with a filter rather than the index.
- The plan shapes above come from a PostgreSQL 16.15 in a sandbox, fully cached; absolute times are not comparable with a hosted database.

### Library boundary check

The base module does not know implementations: `packages/task-repository/src/index.js` has no `import`; `tests/unit/task-repository-library.test.js` (passing on Node.js 24) asserts that and exercises the library with fake synchronous and asynchronous adapters and a fake logger. `src/container.js` is the only place that names `better-sqlite3`, `pg` and the concrete adapters. The public contract is typed in `packages/task-repository/src/index.ts` with the generated `types/index.d.ts`.

### Requirements still open

- Pool wait is **measured** (Docker, PostgreSQL 16.16): 50 clients on a pool of 10 holding connections about 10 ms wait p50 47.86 ms, p95 69.87 ms, max 70.08 ms. The measurement is synthetic and covers queueing only; there is no measurement under the real application workload.
- Scaling at 10, 20 and 40 workers and 20,000 tasks was run under the High performance power plan (`scaling-*-2026-12-08T16-*.json`): steady-state throughput 388.3, 397.1 and 385.0 RPS with mean latency 25.7, 50.2 and 103.3 ms (saturation, Little's law), and 119.6 RPS with `findAll` 5.87 ms at 20,000 tasks (-69% throughput, 4.0x `findAll`). Details in `standards/spec.md` section 19.
- **Separate-process load generator**, so server CPU is not mixed with client CPU.
- **Lighthouse**: recorded (2026-12-08, Lighthouse 12, mobile): 100/100/100/100, FCP 0.6 s, LCP 0.8 s, TBT 0 ms, CLS 0 (spec section 19). Only finding: no text compression (6 KiB). The score covers a 5-task list; large-list behaviour is in the sandbox web vitals. The full HTML report stays on the author's machine (`reports/performance/lighthouse-manual.html`).
- The Node.js 24 CPU profiles (`*-node24-run2.cpuprofile`) are stored; their self-time shares are computed by the verifier when the files are present and are not quoted here.
