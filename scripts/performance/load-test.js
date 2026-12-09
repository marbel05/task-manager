import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { createDatabase } from '../../src/config/database.js';
import { createApplication } from '../../src/container.js';
import { createLogger } from '../../src/logging/logger.js';

const args = Object.fromEntries(
  process.argv.slice(2).map((value) => {
    const [key, raw] = value.replace(/^--/, '').split('=');
    return [key, raw];
  }),
);
const concurrency = Number(args.concurrency ?? 20);
const durationSeconds = Number(args.duration ?? 5);
const datasetSize = Number(args.dataset ?? 5000);
const repetitions = Number(args.repetitions ?? 3);
const label = args.label ?? 'manual';
if (
  ![concurrency, durationSeconds, datasetSize, repetitions].every(Number.isFinite) ||
  concurrency < 1 ||
  durationSeconds < 1 ||
  datasetSize < 1 ||
  repetitions < 1
) {
  throw new Error('Invalid load-test arguments');
}

// Open-loop mode: `--rate=<requests per second>` issues requests on a fixed timetable against a
// server in a separate process (see rate-mode.js). Without `--rate` the closed-loop test below
// runs exactly as before.
if (args.rate !== undefined) {
  const rate = Number(args.rate);
  const warmupSeconds = Number(args.warmup ?? 5);
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(warmupSeconds) || warmupSeconds < 0) {
    throw new Error('Invalid --rate or --warmup argument');
  }
  const { runRateMode } = await import('./rate-mode.js');
  await runRateMode({ label, rate, durationSeconds, datasetSize, repetitions, warmupSeconds });
  await new Promise((resolve) => process.stdout.write('', resolve));
  process.exit(process.exitCode ?? 0);
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-manager-load-'));
const db = createDatabase(path.join(directory, 'load.db'));
const insert = db.prepare(
  'INSERT INTO tasks(title, description, status, deadline) VALUES (?, ?, ?, ?)',
);
const seed = db.transaction((count) => {
  for (let index = 0; index < count; index += 1) {
    insert.run(
      `Seed task ${index + 1}`,
      'Performance dataset',
      ['todo', 'in_progress', 'done'][index % 3],
      null,
    );
  }
});
seed(datasetSize);
const databaseSamples = [];
const logger = createLogger({
  level: 'info',
  write: (line) => {
    const record = JSON.parse(line);
    if (record.layer === 'repository' && record.message === 'Database operation completed') {
      databaseSamples.push({ operation: record.operation, durationMs: record.durationMs });
    }
  },
});
const app = createApplication({ db, logger, version: 'performance-test' });
const server = createServer(app);
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const percentile = (sorted, p) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] : 0;

async function oneRequest(method, route, body) {
  const started = performance.now();
  const operation =
    method === 'GET' && route === '/api/tasks'
      ? 'list'
      : method === 'GET' && route.startsWith('/api/tasks?')
        ? 'filter'
        : method === 'GET'
          ? 'get'
          : method === 'POST'
            ? 'create'
            : method === 'PATCH'
              ? 'update'
              : 'delete';
  let status = 0;
  try {
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    status = response.status;
    if (method === 'POST') {
      const created = await response.json();
      return { operation, latency: performance.now() - started, status, id: created.id };
    }
    if (method === 'GET' && route === '/api/tasks') {
      await response.arrayBuffer();
    } else if (method !== 'DELETE') {
      await response.arrayBuffer();
    }
    return { operation, latency: performance.now() - started, status };
  } catch (error) {
    return { operation, latency: performance.now() - started, status, error: error.message };
  }
}

async function workload(endAt, workerId, results) {
  let sequence = 0;
  while (performance.now() < endAt) {
    const choice = (sequence + workerId) % 20;
    let result;
    if (choice < 8) {
      result = await oneRequest('GET', '/api/tasks');
    } else if (choice < 12) {
      result = await oneRequest('GET', '/api/tasks?status=todo');
    } else if (choice < 16) {
      result = await oneRequest('GET', `/api/tasks/${1 + ((sequence + workerId) % datasetSize)}`);
    } else {
      result = await oneRequest('POST', '/api/tasks', {
        title: `Load ${workerId}-${sequence}`,
        description: 'Temporary load-test task',
        status: 'todo',
      });
      if (result.id) {
        const patch = await oneRequest('PATCH', `/api/tasks/${result.id}`, { status: 'done' });
        const remove = await oneRequest('DELETE', `/api/tasks/${result.id}`);
        results.push(patch, remove);
      }
    }
    results.push(result);
    sequence += 1;
  }
}

const allRuns = [];
try {
  for (let repetition = 1; repetition <= repetitions; repetition += 1) {
    // Warm up using the same mix, then measure a fixed interval.
    const warmup = [];
    await Promise.all(
      Array.from({ length: Math.min(concurrency, 8) }, (_, i) =>
        workload(performance.now() + 500, i, warmup),
      ),
    );
    const eventLoop = monitorEventLoopDelay({ resolution: 10 });
    eventLoop.enable();
    const memoryBefore = process.memoryUsage();
    let peakRss = memoryBefore.rss;
    let peakHeapUsed = memoryBefore.heapUsed;
    const memorySampler = setInterval(() => {
      const sample = process.memoryUsage();
      peakRss = Math.max(peakRss, sample.rss);
      peakHeapUsed = Math.max(peakHeapUsed, sample.heapUsed);
    }, 50);
    const databaseSampleStart = databaseSamples.length;
    const cpuBefore = process.cpuUsage();
    const started = performance.now();
    const results = [];
    await Promise.all(
      Array.from({ length: concurrency }, (_, i) =>
        workload(started + durationSeconds * 1000, i, results),
      ),
    );
    const elapsedMs = performance.now() - started;
    const cpu = process.cpuUsage(cpuBefore);
    const memoryAfter = process.memoryUsage();
    clearInterval(memorySampler);
    eventLoop.disable();
    const databaseRun = databaseSamples.slice(databaseSampleStart);
    const databaseByOperation = Object.fromEntries(
      ['findAll', 'findById', 'create', 'update', 'remove'].map((operation) => {
        const values = databaseRun
          .filter((sample) => sample.operation === operation)
          .map((sample) => sample.durationMs)
          .sort((a, b) => a - b);
        return [
          operation,
          {
            count: values.length,
            mean: Number(
              (values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)).toFixed(
                3,
              ),
            ),
            p95: Number(percentile(values, 0.95).toFixed(3)),
            max: Number((values.at(-1) ?? 0).toFixed(3)),
          },
        ];
      }),
    );
    const latencies = results.map((item) => item.latency).sort((a, b) => a - b);
    const errors = results.filter(
      (item) => item.error || item.status < 200 || item.status >= 400,
    ).length;
    const byOperation = Object.fromEntries(
      ['list', 'filter', 'get', 'create', 'update', 'delete'].map((operation) => {
        const values = results
          .filter((item) => item.operation === operation)
          .map((item) => item.latency)
          .sort((a, b) => a - b);
        return [
          operation,
          {
            count: values.length,
            mean: Number(
              (values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)).toFixed(
                3,
              ),
            ),
            p95: Number(percentile(values, 0.95).toFixed(3)),
          },
        ];
      }),
    );
    const report = {
      label,
      repetition,
      concurrency,
      durationSeconds,
      datasetSize,
      requests: results.length,
      rps: Number((results.length / (elapsedMs / 1000)).toFixed(2)),
      byOperation,
      databaseOperationMs: databaseByOperation,
      latencyMs: {
        mean: Number(
          (
            latencies.reduce((sum, value) => sum + value, 0) / Math.max(1, latencies.length)
          ).toFixed(3),
        ),
        p50: Number(percentile(latencies, 0.5).toFixed(3)),
        p95: Number(percentile(latencies, 0.95).toFixed(3)),
        p99: Number(percentile(latencies, 0.99).toFixed(3)),
        max: Number((latencies.at(-1) ?? 0).toFixed(3)),
      },
      errors,
      cpu: {
        userMs: Number((cpu.user / 1000).toFixed(2)),
        systemMs: Number((cpu.system / 1000).toFixed(2)),
        totalMs: Number(((cpu.user + cpu.system) / 1000).toFixed(2)),
      },
      memory: {
        rssBefore: memoryBefore.rss,
        rssAfter: memoryAfter.rss,
        peakRss,
        heapUsedBefore: memoryBefore.heapUsed,
        heapUsedAfter: memoryAfter.heapUsed,
        peakHeapUsed,
        heapTotalAfter: memoryAfter.heapTotal,
      },
      eventLoopDelayMs: {
        mean: Number((eventLoop.mean / 1e6).toFixed(3)),
        p95: Number((eventLoop.percentile(95) / 1e6).toFixed(3)),
        max: Number((eventLoop.max / 1e6).toFixed(3)),
      },
      elapsedMs: Number(elapsedMs.toFixed(2)),
    };
    allRuns.push(report);
    process.stdout.write(`${JSON.stringify(report)}\n`);
  }
  const outDir = path.resolve('reports/performance');
  fs.mkdirSync(outDir, { recursive: true });
  const output = path.join(
    outDir,
    `${label}-${new Date().toISOString().replaceAll(':', '-')}.json`,
  );
  fs.writeFileSync(
    output,
    `${JSON.stringify({ runtime: process.version, platform: `${os.platform()}-${os.arch()}`, generatedAt: new Date().toISOString(), configuration: { concurrency, durationSeconds, datasetSize, repetitions }, runs: allRuns }, null, 2)}\n`,
  );
  process.stdout.write(`Saved ${output}\n`);
} finally {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
