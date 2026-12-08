# Performance report artifacts

All benchmark databases are temporary and are deleted when the script exits. No production or checked-in SQLite file is opened by the load test.

## Reproduction

```bash
npm run perf:load          # or: make load
npm run perf:profile       # or: make profile  (CPU/heap profiles)
npm run perf:scaling       # or: make scaling  (10/20/40 workers, 20,000 tasks)
npm run perf:plan          # SQLite EXPLAIN QUERY PLAN
npm run perf:explain       # or: make explain  (PostgreSQL in a disposable Docker container)
npm run perf:lighthouse    # or: make lighthouse  (needs Chrome; report goes to lighthouse-*.report.html)
npm run perf:verify        # or: make perf-verify  (recompute figures, check documents)
```

Defaults: 20 concurrent workers, 5 seconds per repetition, 5,000 seeded tasks, 3 repetitions. Override with `--concurrency=`, `--duration=`, `--dataset=`, `--repetitions=` (npm: after `--`) or with `LOAD_CONCURRENCY`, `LOAD_DURATION`, `LOAD_DATASET`, `LOAD_REPETITIONS` (make).

To compare two versions, create a worktree of the baseline commit, copy `scripts/performance/` into it, run `npm ci` there, and alternate baseline and current runs (baseline, current, baseline, current, ...) with identical parameters on the same machine. On Windows use the High performance power plan and keep the machine plugged in; the Balanced plan produced results that varied by a factor of two.

## Authoritative files (Node.js v24.14.0, Windows, High performance power plan)

- `ab-baseline-r1..r3-*.json`: clean Git `HEAD` `bc06689` plus the measurement script. Three rounds, three repetitions each.
- `ab-after-r1..r3-*.json`: working copy with `packages/task-repository`, interleaved with the baseline rounds above.
- `baseline-profile-node24-run2-*.json`, `after-profile-node24-run2-*.json` and the matching `baseline-node24-run2.cpuprofile/.heapprofile`, `after-node24-run2.cpuprofile/.heapprofile`: profiled 8-second workloads.
- `postgres-explain-pg16-2026-12-06.json`: PostgreSQL 16.15 `EXPLAIN (ANALYZE, BUFFERS)` for the six repository statements at 5,000 and 20,000 rows, median of 7 repetitions, row counts and sizes.
- `postgres-index-selectivity-pg16-2026-12-06.txt`: full output of `scripts/performance/postgres-explain.sql` (even versus skewed status distribution, with and without `idx_tasks_status_id`).
- `reconciliation-2026-12-06.json`: output of `npm run perf:verify`. It recomputes means, standard deviations, exact permutation tests and CPU-profile shares from the primary files and checks that `standards/spec.md`, `standards/architecture-audit.md` and `DEFENSE.md` state the same values and none of the withdrawn claims.

- `web-vitals-sandbox-2026-12-08.json` and `web-vitals-sandbox-method.cjs`: web vitals of the prototype UI measured with Playwright/Chromium under a mobile emulation in a cloud sandbox (not Lighthouse scores; mock API).
- `lighthouse-*.report.html/.json/.summary.json`: output of `npm run perf:lighthouse` once it has been run.

## Files kept as history or evidence of variance (not used for conclusions)

- First audit pass, Node.js v22.16.0 (Linux): `baseline-final-*`, `load-2026-12-06T15-0*`, `profile-*`, `baseline-profile-final-*`, `baseline-final.*` / `after-final.*` profiles, `sqlite-query-plan.json`. The +18% RPS seen there was not reproduced on Node.js 24; see the audit.
- `scaling-c10-*`, `scaling-c20-*`, `scaling-c40-*`, `scaling-20k-c10-*` (2026-12-08, High performance): scaling matrix from `npm run perf:scaling`.

## Files kept as evidence of variance (continued)

- Node.js 24 runs under the Balanced power plan: `baseline-node24-*`, `after-node24-*`, `after-node24-c10-*`, `after-node24-c40-*`, `after-node24-20k-*`, `baseline-profile-node24-2*`, `after-profile-node24-2*`, `after-node24-run1.*`. Identical repetitions varied between 95 and 196 RPS.

## Method limits

- The load generator and the HTTP server run in the same Node.js process, so process CPU includes both and loopback network wait is not isolated.
- Nine runs per side with about 10% spread resolve differences larger than roughly 15%, not smaller ones. Repetition 1 of every report is slower (JIT warm-up).
- PostgreSQL plans were taken on a local server in a cloud sandbox (all data cached). Plan shapes and growth with row count transfer; absolute milliseconds do not. Pool wait (`poolWait` in `postgres-explain-2026-12-08T16-19-40.572Z.json`, from `npm run perf:explain` in Docker) is synthetic: it measures pool queueing for 50 clients on a pool of 10, not application latency.
- The extraction preserves SQL behaviour and is not claimed as a performance optimization.
