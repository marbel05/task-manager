# Apply instructions — Task Manager final changes

## 1. Baseline

These changes were prepared from the supplied `task-manager.zip` snapshot. Its Git metadata identified branch `main` at commit:

`18ff0129578ef31b780965fc4d67fcacc5057c7a`

The archive's working-tree files, rather than a fresh Git checkout, were treated as the source of truth. No commit, push, or remote repository operation was performed.

## 2. Files changed and created

**Changed**

- `DEFENSE.md`
- `package.json`
- `src/config/database.js`
- `src/controllers/task.controller.js`
- `src/errors/app-errors.js`
- `src/middleware/request-context.js`
- `src/prototypes/in-memory-task-repository.js`
- `src/repositories/task.repository.js`
- `src/services/task.service.js`
- `standards/adr/0002-sqlite-database.md`
- `standards/adr/0004-dependency-injection-lifecycle-and-request-context.md`
- `standards/adr/0005-transaction-and-logging-boundaries.md`
- `standards/adr/0006-idempotency-and-retries.md`
- `standards/architecture-audit.md`
- `standards/spec.md`
- `tests/unit/task.service.test.js`

**Created**

- `APPLY_INSTRUCTIONS.md`
- `scripts/jest-resolve-compat.cjs`
- `scripts/jest-resolver.cjs`
- `scripts/run-jest.js`
- `src/config/migrations/001-idempotency.sql`
- `tests/integration/idempotency.test.js`
- `tests/unit/task.repository-retries.test.js`

The Jest resolver compatibility scripts keep the test command executable with the split Jest 30.5.x resolver packages present in the supplied dependency snapshot. They do not skip, replace, or weaken tests.

## 3. Safe application

1. Stop the Task Manager server.
2. Make a backup of the entire local project, especially `data/tasks.db`, `.env` files and any local uncommitted work.
3. Verify that the local project is based on the supplied snapshot/commit above. If it has additional local changes, compare the listed files before overwriting them.
4. Extract this ZIP into the existing project root, preserving directory paths, and allow the listed changed files to be replaced. Do not extract over `.git`, `node_modules`, `.env`, or local database files; they are not included.
5. From the project root, run `npm ci` to install dependencies from the existing lockfile.
6. Run all verification commands listed in section 4.

No new npm package dependency is introduced; `package-lock.json` is unchanged.

## 4. Verification commands

```sh
npm run format:check
npm run lint
npm run build
npm run test:smoke
npm test
npm run test:prototype
```

## 5. Database migration

No manual SQL command is required. On startup, `createDatabase()` runs idempotent `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` statements before the server begins listening. Existing `tasks` rows are not changed.

The additive migration is also provided as `src/config/migrations/001-idempotency.sql` for review/manual deployment workflows. It creates `idempotency_records` and its indexes. Existing databases receive the same schema automatically on application startup. Back up the DB before the first upgraded startup.

Idempotency records are retained indefinitely in this version and remain after task deletion. Do not drop this table if clients may still replay keys.

## 6. Rollback

1. Stop the server and preserve a backup of the upgraded database.
2. Restore the pre-upgrade project backup (or restore the original versions of the changed files listed above).
3. The added table/indexes are additive and do not alter the `tasks` table. The previous application can ignore them. If a complete schema rollback is required and no idempotency history must be retained, run:

```sql
DROP INDEX IF EXISTS idx_idempotency_records_created_at;
DROP INDEX IF EXISTS idx_idempotency_records_task_id;
DROP TABLE IF EXISTS idempotency_records;
```

4. Restore the pre-upgrade `data/tasks.db` backup if task rows created after the upgrade must also be discarded. Do not delete or replace the local database without a verified backup.
5. Do not run `git reset`, commit, or push as part of applying or rolling back this archive.
