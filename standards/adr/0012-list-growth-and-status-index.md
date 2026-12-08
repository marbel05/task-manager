# ADR 0012: Keep the Status Index; Treat the Unbounded List as the Scaling Risk

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decision makers:** Task Manager maintainers

## Context and problem statement

The performance audit localized the repository as the module whose cost grows with data and whose synchronous calls occupy about half of the single event-loop thread (49.3% of wall time on the Node.js 24 baseline). Two follow-up questions needed measured answers before any change:

1. Does the managed PostgreSQL index `idx_tasks_status_id ON tasks(status, id DESC)` help, and should it be added to SQLite? A SQLite experiment had shown it 16.2% slower.
2. Is the extraction into `packages/task-repository` a performance change?

## Evidence

- Node.js 24 A/B, 9 interleaved runs per side: no significant difference (RPS 357.30 baseline, 349.20 after; every permutation p-value above 0.2). The extraction is performance-neutral.
- PostgreSQL 16.15 `EXPLAIN (ANALYZE, BUFFERS)`: `list` and status filter grow 3.9x and 4.1x when the table grows 4x (0.61 to 2.38 ms and 0.54 to 2.19 ms); get-by-ID and writes stay near constant (1.2x to 1.6x).
- With data split evenly across statuses the planner never uses `idx_tasks_status_id` (it walks `tasks_pkey` backwards and filters); with 1% of rows in the requested status it uses a bitmap index scan and is about 4.6x faster (0.29 to 0.38 ms versus 1.64 to 1.77 ms). With 94% in the requested status nothing helps (4.2 to 4.5 ms).

## Decision

1. Keep `idx_tasks_status_id` on PostgreSQL unchanged. Do not add a status index to SQLite (measured slower there, and no PostgreSQL-style bitmap scan is available to rescue it).
2. Do not change the repository SQL or public API in this iteration. No optimization is claimed for the library extraction.
3. Record pagination (`LIMIT`/cursor on `GET /api/tasks`) as the follow-up that addresses the measured linear growth. It changes the public API and needs its own reviewed decision.

## Consequences

- The deployed schema and the compatibility contract are unchanged; blue-green rollback stays trivial.
- The status index carries a write and storage cost (688 kB, about 40% of the table size at 20,000 rows) that pays off only when the requested status is rare. That is an assumption about real usage; it was not measured on production data and should be revisited with real status distributions.
- Because list cost is linear in table size, a database that grows past tens of thousands of tasks will see latency and event-loop blocking rise until pagination exists.

## Evidence files

`reports/performance/postgres-explain-pg16-2026-12-06.json`, `reports/performance/postgres-index-selectivity-pg16-2026-12-06.txt`, `reports/performance/reconciliation-2026-12-06.json`, `scripts/performance/postgres-explain.sql`, `standards/spec.md` section 19.
