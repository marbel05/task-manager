import { createPostgresDatabase } from './database.js';

// Keep this list explicit: identifiers cannot be parameterized in PostgreSQL.
const indexes = [
  ['idx_tasks_status_id', 'ON tasks(status, id DESC)'],
  ['idx_idempotency_created_at', 'ON idempotency_records(created_at)'],
  ['idx_idempotency_task_id', 'ON idempotency_records(task_id)'],
];

const pool = await createPostgresDatabase();
let client;
let lockAcquired = false;
try {
  client = await pool.connect();
  // Session lock serializes this non-transactional operation across deploy runners.
  await client.query('SELECT pg_advisory_lock($1::bigint)', ['74201934']);
  lockAcquired = true;
  for (const [name, definition] of indexes) {
    const existing = await client.query(
      `SELECT i.indisvalid
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = $1 AND n.nspname = current_schema()`,
      [name],
    );

    if (existing.rowCount && !existing.rows[0].indisvalid) {
      // CREATE INDEX CONCURRENTLY can leave an invalid index after interruption.
      await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
    }

    // This script is deliberately outside startup and outside an explicit transaction.
    await client.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ${definition}`);

    const verification = await client.query(
      `SELECT i.indisvalid
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = $1 AND n.nspname = current_schema()`,
      [name],
    );
    if (!verification.rowCount || !verification.rows[0].indisvalid) {
      throw new Error(`Index ${name} was not created in a valid state`);
    }
    process.stdout.write(`Verified concurrent index ${name}\n`);
  }
} finally {
  try {
    if (client && lockAcquired) {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', ['74201934']);
    }
  } finally {
    client?.release();
    await pool.end();
  }
}
