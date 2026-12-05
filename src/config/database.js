import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_DATABASE_PATH = path.resolve('data', 'tasks.db');

/** Local-development SQLite adapter. Staging/production use PostgreSQL. */
export function createDatabase(filename = DEFAULT_DATABASE_PATH, { timeout } = {}) {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
  }
  const db = new Database(filename, timeout === undefined ? undefined : { timeout });
  try {
    db.pragma('foreign_keys = ON');
    db.exec(`CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done')),
      deadline TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS idempotency_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL, task_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id,idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS idx_idempotency_records_created_at ON idempotency_records(created_at);
    CREATE INDEX IF NOT EXISTS idx_idempotency_records_task_id ON idempotency_records(task_id);`);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export async function createPostgresDatabase(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is required for PostgreSQL');
  }
  const { Pool } = await import('pg');
  const pool = new Pool({
    connectionString,
    max: Number(process.env.DB_POOL_MAX || 10),
    ssl: process.env.PGSSLMODE === 'require' ? { rejectUnauthorized: true } : undefined,
  });
  try {
    await pool.query('SELECT 1');
    return pool;
  } catch (error) {
    await pool.end();
    throw error;
  }
}

export function verifyDatabase(db) {
  if (typeof db.prepare === 'function') {
    const row = db.prepare('SELECT 1 AS ok').get();
    if (row?.ok !== 1) {
      throw new Error('Database check returned an unexpected result');
    }
    return;
  }
  return db.query('SELECT 1 AS ok').then(({ rows }) => {
    if (Number(rows[0]?.ok) !== 1) {
      throw new Error('Database check returned an unexpected result');
    }
  });
}
