import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

/**
 * PostgreSQL EXPLAIN (ANALYZE, BUFFERS) measurement for the six repository operations, plus a
 * connection-pool wait measurement.
 *
 * Safety: this script never reads DATABASE_URL. It needs an explicit disposable database in
 * PG_EXPLAIN_URL and PG_EXPLAIN_CONFIRM_DISPOSABLE=yes. All objects live in a dedicated schema
 * that is dropped at the end, and every data-changing statement is rolled back.
 *
 *   PG_EXPLAIN_URL=postgres://user:pass@localhost:5432/scratch \
 *   PG_EXPLAIN_CONFIRM_DISPOSABLE=yes node scripts/performance/postgres-explain.js
 *
 * Optional: PG_EXPLAIN_ROWS (default 5000), PG_POOL_MAX (default 10), PG_POOL_CLIENTS (default 50).
 */
const url = process.env.PG_EXPLAIN_URL;
const refusal = 'Refusing to run: set PG_EXPLAIN_URL and PG_EXPLAIN_CONFIRM_DISPOSABLE=yes\n';
if (!url || process.env.PG_EXPLAIN_CONFIRM_DISPOSABLE !== 'yes') {
  process.stderr.write(refusal);
  process.exit(2);
}

const { Pool } = await import('pg');
const rows = Number(process.env.PG_EXPLAIN_ROWS || 5000);
const poolMax = Number(process.env.PG_POOL_MAX || 10);
const poolClients = Number(process.env.PG_POOL_CLIENTS || 50);
const schema = `perf_explain_${process.pid}`;
const migration = path.resolve('src/config/migrations/postgres/structural/001-core.sql');
const STATUS_SQL = "SELECT * FROM tasks WHERE status='todo' ORDER BY id DESC";
const INSERT_SQL =
  "INSERT INTO tasks(title,description,status,deadline) VALUES('x','y','todo',NULL) RETURNING *";
const MiB = 1024 * 1024;

function updateSql(id) {
  return `UPDATE tasks SET title='x',description='y',status='done',deadline=NULL,updated_at=now() WHERE id=${id} RETURNING *`;
}

function walk(plan, nodes = []) {
  nodes.push({
    nodeType: plan['Node Type'],
    relation: plan['Relation Name'],
    index: plan['Index Name'],
    estimatedRows: plan['Plan Rows'],
    actualRows: plan['Actual Rows'],
    actualLoops: plan['Actual Loops'],
    sharedHitBlocks: plan['Shared Hit Blocks'],
    sharedReadBlocks: plan['Shared Read Blocks'],
  });
  for (const child of plan.Plans ?? []) {
    walk(child, nodes);
  }
  return nodes;
}

const pool = new Pool({ connectionString: url, max: 1 });
const client = await pool.connect();
const report = {
  generatedAt: new Date().toISOString(),
  runtime: process.version,
  datasetRows: rows,
  server: null,
  statements: {},
  poolWait: null,
};

async function explain(name, sql, { rollback = false } = {}) {
  if (rollback) {
    await client.query('BEGIN');
  }
  try {
    const { rows: result } = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);
    const entry = result[0]['QUERY PLAN'][0];
    report.statements[name] = {
      sql,
      planningTimeMs: entry['Planning Time'],
      executionTimeMs: entry['Execution Time'],
      nodes: walk(entry.Plan),
    };
  } finally {
    if (rollback) {
      await client.query('ROLLBACK');
    }
  }
}

try {
  report.server = (await client.query('SHOW server_version')).rows[0].server_version;
  await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`SET search_path TO ${schema}`);
  await client.query(fs.readFileSync(migration, 'utf8'));
  await client.query(
    `INSERT INTO tasks(title, description, status)
     SELECT 'Task ' || n, 'EXPLAIN sample', (ARRAY['todo','in_progress','done'])[1 + n % 3]
     FROM generate_series(1, ${rows}) AS n`,
  );
  // Same index the project already manages in src/config/create-indexes.js.
  await client.query('CREATE INDEX idx_tasks_status_id ON tasks(status, id DESC)');
  await client.query('ANALYZE tasks');

  const midId = Math.floor(rows / 2);
  await explain('list', 'SELECT * FROM tasks ORDER BY id DESC');
  await explain('filterByStatusWithIndex', STATUS_SQL);
  await explain('getById', `SELECT * FROM tasks WHERE id=${midId}`);
  await explain('create', INSERT_SQL, { rollback: true });
  await explain('update', updateSql(midId), { rollback: true });
  await explain('remove', `DELETE FROM tasks WHERE id=${midId}`, { rollback: true });

  // Measurement only: the existing index is dropped inside this scratch schema to compare plans.
  await client.query('DROP INDEX idx_tasks_status_id');
  await client.query('ANALYZE tasks');
  await explain('filterByStatusWithoutIndex', STATUS_SQL);
  await client.query('CREATE INDEX idx_tasks_status_id ON tasks(status, id DESC)');

  // Pool wait: more concurrent requests than pool slots; time spent waiting for connect().
  const measuredPool = new Pool({ connectionString: url, max: poolMax });
  const waits = [];
  await Promise.all(
    Array.from({ length: poolClients }, async () => {
      const started = performance.now();
      const borrowed = await measuredPool.connect();
      waits.push(performance.now() - started);
      try {
        await borrowed.query('SELECT pg_sleep(0.01)');
      } finally {
        borrowed.release();
      }
    }),
  );
  await measuredPool.end();
  waits.sort((a, b) => a - b);
  const at = (q) => waits[Math.min(waits.length - 1, Math.floor(q * waits.length))];
  report.poolWait = {
    poolMax,
    concurrentClients: poolClients,
    holdTimeMs: 10,
    waitMs: { min: waits[0], p50: at(0.5), p95: at(0.95), max: waits[waits.length - 1] },
    note: 'Synthetic: each client holds a connection for ~10 ms; it measures pool queueing, not application latency.',
  };
  const size = await client.query(`SELECT pg_total_relation_size('tasks') AS bytes`);
  report.tableSizeMiB = Number(size.rows[0].bytes) / MiB;
} finally {
  await client.query('RESET search_path');
  await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  client.release();
  await pool.end();
}

const output = path.resolve(
  'reports/performance',
  `postgres-explain-${report.generatedAt.replace(/[:]/g, '-')}.json`,
);
fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\nSaved ${output}\n`);
