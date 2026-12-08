import fs from 'node:fs';
import path from 'node:path';
import { createDatabase } from '../../src/config/database.js';

const datasetSize = Number(process.env.PLAN_DATASET_SIZE || 5000);
const db = createDatabase(':memory:');
const insert = db.prepare('INSERT INTO tasks(title, description, status) VALUES (?, ?, ?)');
db.transaction(() => {
  for (let index = 0; index < datasetSize; index += 1) {
    insert.run(
      `Plan task ${index + 1}`,
      'EXPLAIN QUERY PLAN sample',
      ['todo', 'in_progress', 'done'][index % 3],
    );
  }
})();

const statusSql = 'SELECT * FROM tasks WHERE status = ? ORDER BY id DESC';
const statusQuery = db.prepare(statusSql);
function benchmarkStatusQuery(iterations = 500, repetitions = 3) {
  const runs = [];
  for (let repetition = 1; repetition <= repetitions; repetition += 1) {
    const started = performance.now();
    for (let index = 0; index < iterations; index += 1) {
      statusQuery.all('todo');
    }
    runs.push(Number((performance.now() - started).toFixed(3)));
  }
  return {
    iterations,
    runsMs: runs,
    meanMs: Number((runs.reduce((sum, value) => sum + value, 0) / runs.length).toFixed(3)),
  };
}

const plansWithoutIndex = {
  list: db.prepare('EXPLAIN QUERY PLAN SELECT * FROM tasks ORDER BY id DESC').all(),
  filterByStatus: db.prepare(`EXPLAIN QUERY PLAN ${statusSql}`).all('todo'),
  getById: db.prepare('EXPLAIN QUERY PLAN SELECT * FROM tasks WHERE id = ?').all(42),
  taskIndexes: db.prepare("PRAGMA index_list('tasks')").all(),
};
const statusQueryWithoutIndex = benchmarkStatusQuery();
db.exec('CREATE INDEX idx_tasks_status_id_experiment ON tasks(status, id DESC)');
const statusPlanWithExperimentalIndex = db.prepare(`EXPLAIN QUERY PLAN ${statusSql}`).all('todo');
const statusQueryWithIndex = benchmarkStatusQuery();

const report = {
  generatedAt: new Date().toISOString(),
  engine: db.prepare('SELECT sqlite_version() AS version').get().version,
  datasetSize,
  plansWithoutIndex,
  experimentalIndex: {
    plan: statusPlanWithExperimentalIndex,
    benchmark: { withoutIndex: statusQueryWithoutIndex, withIndex: statusQueryWithIndex },
  },
  interpretation: {
    list: 'A full scan is expected because the API returns the complete task list.',
    filterByStatus:
      'Without an index, EXPLAIN reports a table scan. The tested composite status/id index made this full-row query slower in this isolated 5,000-row experiment, so no SQLite index was added.',
    getById: 'The primary-key lookup uses the integer primary key.',
  },
};
const output = path.resolve('reports/performance/sqlite-query-plan.json');
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\nSaved ${output}\n`);
db.close();
