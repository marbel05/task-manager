import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationRoot = path.join(here, 'migrations', 'postgres');

const MIGRATION_KINDS = Object.freeze({
  structural: {
    directory: path.join(migrationRoot, 'structural'),
    ledger: 'schema_migrations',
    lock: '74201931',
  },
  data: {
    directory: path.join(migrationRoot, 'data'),
    ledger: 'data_migrations',
    lock: '74201932',
  },
});

function checksum(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

function assertKind(kind) {
  const config = MIGRATION_KINDS[kind];
  if (!config) {
    throw new TypeError(`Unknown migration kind: ${kind}`);
  }
  return config;
}

async function getMigrationFiles(directory) {
  const files = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort();
  if (new Set(files).size !== files.length) {
    throw new Error(`Duplicate migration filenames in ${directory}`);
  }
  return files;
}

/**
 * Runs one migration class at a time. Each migration and its ledger update share
 * a transaction. A transaction-scoped advisory lock serializes concurrent deploys.
 * Structural and data migrations intentionally have independent ledgers and locks.
 */
export async function runMigrationSet(pool, kind) {
  const config = assertKind(kind);
  const files = await getMigrationFiles(config.directory);
  const applied = [];

  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    const sql = await readFile(path.join(config.directory, file), 'utf8');
    const digest = checksum(sql);
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [config.lock]);
      await client.query(`CREATE TABLE IF NOT EXISTS ${config.ledger} (
        version TEXT PRIMARY KEY,
        checksum TEXT,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      // Upgrade the original schema_migrations ledger without discarding its history.
      await client.query(`ALTER TABLE ${config.ledger} ADD COLUMN IF NOT EXISTS checksum TEXT`);

      const existing = await client.query(
        `SELECT checksum FROM ${config.ledger} WHERE version = $1`,
        [version],
      );

      if (existing.rowCount) {
        const recordedChecksum = existing.rows[0].checksum;
        if (recordedChecksum && recordedChecksum !== digest) {
          throw new Error(
            `Applied ${kind} migration ${version} was modified; add a new migration instead`,
          );
        }
        if (!recordedChecksum) {
          await client.query(`UPDATE ${config.ledger} SET checksum = $1 WHERE version = $2`, [
            digest,
            version,
          ]);
        }
        await client.query('COMMIT');
        continue;
      }

      await client.query(sql);
      await client.query(`INSERT INTO ${config.ledger}(version, checksum) VALUES ($1, $2)`, [
        version,
        digest,
      ]);
      await client.query('COMMIT');
      applied.push(version);
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve the original migration error if the connection is already broken.
      }
      error.message = `${kind} migration ${version} failed: ${error.message}`;
      throw error;
    } finally {
      client.release();
    }
  }

  return applied;
}

/** Structural migrations only; safe for automatic container startup. */
export function runStructuralMigrations(pool) {
  return runMigrationSet(pool, 'structural');
}

/** Data backfills/transforms are explicit operational actions, never startup work. */
export function runDataMigrations(pool) {
  return runMigrationSet(pool, 'data');
}

// Kept as a narrow compatibility alias: it must never include data migrations.
export const runMigrations = runStructuralMigrations;
