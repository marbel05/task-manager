import { createPostgresDatabase } from './database.js';
import { runDataMigrations, runStructuralMigrations } from './migrate.js';

const kind = process.argv[2] || 'structural';
if (!['structural', 'data'].includes(kind)) {
  throw new Error('Usage: node src/config/migrate-cli.js [structural|data]');
}

const pool = await createPostgresDatabase();
try {
  const applied =
    kind === 'data' ? await runDataMigrations(pool) : await runStructuralMigrations(pool);
  process.stdout.write(
    `${kind} migrations complete; newly applied: ${applied.length ? applied.join(', ') : 'none'}\n`,
  );
} finally {
  await pool.end();
}
