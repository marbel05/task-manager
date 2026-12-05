import { createPostgresDatabase } from './database.js';

const pool = await createPostgresDatabase();
try {
  if (process.env.SEED_DEMO_DATA !== 'true') {
    process.stdout.write('Seed skipped; set SEED_DEMO_DATA=true to opt in\n');
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', ['74201933']);
      await client.query(
        `INSERT INTO tasks(title, description, status)
         SELECT 'Example task', 'Seeded example', 'todo'
         WHERE NOT EXISTS (
           SELECT 1 FROM tasks
           WHERE title = 'Example task' AND description = 'Seeded example'
         )`,
      );
      await client.query('COMMIT');
      process.stdout.write('Seed completed (idempotent)\n');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve the original seed error.
      }
      throw error;
    } finally {
      client.release();
    }
  }
} finally {
  await pool.end();
}
