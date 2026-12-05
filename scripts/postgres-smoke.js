import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPostgresDatabase } from '../src/config/database.js';
import { runDataMigrations, runStructuralMigrations } from '../src/config/migrate.js';
import { createLogger } from '../src/logging/logger.js';
import { startServer } from '../src/bootstrap.js';

const pool = await createPostgresDatabase();
try {
  // Startup migrations are safe to run repeatedly and concurrently.
  await Promise.all([runStructuralMigrations(pool), runStructuralMigrations(pool)]);
  await runStructuralMigrations(pool);

  const schemaRows = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
  assert.equal(schemaRows.rowCount, 1, 'only structural migrations belong in schema_migrations');
  assert.equal(schemaRows.rows[0].version, '001-core');
  const dataLedgerBefore = await pool.query(
    "SELECT to_regclass('public.data_migrations') AS ledger",
  );
  assert.equal(dataLedgerBefore.rows[0].ledger, null, 'startup must not create/run data ledger');

  // Data migrations are a separate, explicit, repeatable operation.
  await runDataMigrations(pool);
  await runDataMigrations(pool);
  const dataRows = await pool.query('SELECT version FROM data_migrations ORDER BY version');
  assert.equal(dataRows.rowCount, 1);
  assert.equal(dataRows.rows[0].version, '001-data-normalization');

  for (const [script, extra] of [
    ['src/config/create-indexes.js', {}],
    ['src/config/seed.js', { SEED_DEMO_DATA: 'true' }],
    ['src/config/seed.js', { SEED_DEMO_DATA: 'true' }],
  ]) {
    const result = spawnSync(process.execPath, [script], {
      env: { ...process.env, ...extra },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, `${script} failed: ${result.stderr}`);
  }

  const indexCheck = await pool.query(
    "SELECT count(*)::int AS count FROM pg_indexes WHERE schemaname=current_schema() AND indexname IN ('idx_tasks_status_id','idx_idempotency_created_at','idx_idempotency_task_id')",
  );
  assert.equal(indexCheck.rows[0].count, 3, 'all concurrent indexes must exist');
  const seedCheck = await pool.query(
    "SELECT count(*)::int AS count FROM tasks WHERE title='Example task' AND description='Seeded example'",
  );
  assert.equal(seedCheck.rows[0].count, 1, 'seed must be idempotent');
} finally {
  await pool.end();
}

const { server, db } = await startServer({
  port: 0,
  logger: createLogger({ level: 'silent' }),
});
try {
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');
  const version = await fetch(`${base}/version`);
  assert.equal(version.status, 200);
  assert.equal((await version.json()).sha, process.env.APP_VERSION || 'development');

  const payload = {
    title: 'PostgreSQL smoke task',
    description: 'Created by the hosted adapter smoke check',
    status: 'todo',
    deadline: null,
  };
  const createOptions = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'postgres-smoke-key' },
    body: JSON.stringify(payload),
  };
  const createdResponse = await fetch(`${base}/api/tasks`, createOptions);
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  const replayResponse = await fetch(`${base}/api/tasks`, createOptions);
  assert.equal(replayResponse.status, 200, 'same idempotency request must replay');
  const replayed = await replayResponse.json();
  assert.equal(String(replayed.id), String(created.id));
  const mismatchResponse = await fetch(`${base}/api/tasks`, {
    ...createOptions,
    body: JSON.stringify({ ...payload, title: 'different payload' }),
  });
  assert.equal(mismatchResponse.status, 409, 'idempotency payload mismatch must conflict');
  const getTask = await fetch(`${base}/api/tasks/${created.id}`);
  assert.equal(getTask.status, 200);
  const updatedResponse = await fetch(`${base}/api/tasks/${created.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'done' }),
  });
  assert.equal(updatedResponse.status, 200);
  assert.equal((await updatedResponse.json()).status, 'done');
  const deletedResponse = await fetch(`${base}/api/tasks/${created.id}`, { method: 'DELETE' });
  assert.equal(deletedResponse.status, 204);
} finally {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await db.end();
}
process.stdout.write('PostgreSQL migration separation, seed, indexes, and HTTP checks passed\n');
