import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * Starts a disposable PostgreSQL 16 container, runs the EXPLAIN (ANALYZE, BUFFERS) and pool-wait
 * script and the status-index selectivity SQL against it, then removes the container.
 *
 *   npm run perf:explain
 *
 * Requires Docker. The container is anonymous, bound to 127.0.0.1 and removed on exit; the
 * measurement scripts only touch a scratch schema inside it. Optional: PG_EXPLAIN_PORT (default 55432).
 */
const port = process.env.PG_EXPLAIN_PORT || '55432';
const name = `tm-explain-${process.pid}`;
const docker = (args, options = {}) => spawnSync('docker', args, { encoding: 'utf8', ...options });

const started = docker([
  'run',
  '-d',
  '--rm',
  '--name',
  name,
  '-e',
  'POSTGRES_PASSWORD=explain',
  '-p',
  `127.0.0.1:${port}:5432`,
  'postgres:16-alpine',
]);
if (started.status !== 0) {
  process.stderr.write(`docker run failed: ${started.stderr || started.error}\n`);
  process.exit(1);
}

let exitCode = 0;
try {
  // Probe over TCP: the image's temporary init server listens on a unix socket only.
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    ready = docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).status === 0;
    if (!ready) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
  if (!ready) {
    throw new Error('PostgreSQL container did not become ready within 60 seconds');
  }

  const explain = spawnSync(process.execPath, ['scripts/performance/postgres-explain.js'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      PG_EXPLAIN_URL: `postgres://postgres:explain@127.0.0.1:${port}/postgres`,
      PG_EXPLAIN_CONFIRM_DISPOSABLE: 'yes',
    },
  });
  if (explain.status !== 0) {
    throw new Error(`postgres-explain.js exited with ${explain.status}`);
  }

  const sql = fs.readFileSync('scripts/performance/postgres-explain.sql');
  const selectivity = docker(['exec', '-i', name, 'psql', '-U', 'postgres', '-X', '-q'], {
    input: sql,
  });
  const output = path.resolve(
    'reports/performance',
    `postgres-index-selectivity-docker-${new Date().toISOString().replaceAll(':', '-')}.txt`,
  );
  fs.writeFileSync(output, `${selectivity.stdout}${selectivity.stderr}`);
  process.stdout.write(`Saved ${output}\n`);
  if (selectivity.status !== 0) {
    throw new Error('selectivity SQL failed');
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  exitCode = 1;
} finally {
  docker(['stop', name]);
}
process.exit(exitCode);
