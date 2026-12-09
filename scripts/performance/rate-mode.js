import { fork } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Open-loop ("constant arrival rate") mode of load-test.js, enabled with `--rate=<requests/s>`.
 *
 * The closed-loop mode (`--concurrency`) sends the next request only after the previous one has
 * finished, so a slow server is offered less work and measures its own maximum. Here requests are
 * issued on a fixed timetable regardless of how fast the server answers, and every latency is
 * measured from the moment the request was due, so queueing is not hidden.
 *
 * The server runs as a separate process on a temporary SQLite database (its own CPU, memory and
 * event loop); `server-probe.mjs` reports those figures back over IPC.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(here, '../../src/server.js');
const probeModule = pathToFileURL(path.join(here, 'server-probe.mjs')).href;

// Same request mix as the closed-loop mode and spec.md section 19. One cycle is 20 jobs:
// 8 x GET /api/tasks, 4 x filter by status, 4 x GET by id and 4 x create -> update -> delete
// chains, i.e. 8 + 4 + 4 + 4 x 3 = 28 HTTP requests.
const CYCLE_JOBS = 20;
const CYCLE_REQUESTS = 28;
const REQUEST_TIMEOUT_MS = 10_000;
const DRAIN_TIMEOUT_MS = 15_000;

const percentile = (sorted, p) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] : 0;
const round = (value, digits = 3) => Number(value.toFixed(digits));

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mean = sorted.reduce((sum, value) => sum + value, 0) / Math.max(1, sorted.length);
  return {
    count: sorted.length,
    mean: round(mean),
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted.at(-1) ?? 0),
  };
}

function operationOf(method, route) {
  if (method === 'GET') {
    if (route === '/api/tasks') {
      return 'list';
    }
    return route.startsWith('/api/tasks?') ? 'filter' : 'get';
  }
  return { POST: 'create', PATCH: 'update', DELETE: 'delete' }[method];
}

const isFailure = (item) => Boolean(item.error) || item.status < 200 || item.status >= 400;

async function sendRequest(baseUrl, method, route, body, intendedStart) {
  const sentAt = performance.now();
  const result = { operation: operationOf(method, route), status: 0, sentAt };
  try {
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    result.status = response.status;
    if (method === 'POST' && response.ok) {
      result.id = (await response.json()).id;
    } else {
      await response.arrayBuffer();
    }
  } catch (error) {
    result.error = error.name === 'TimeoutError' ? 'timeout' : error.message;
  }
  result.completedAt = performance.now();
  // Latency counts from when the request was due (not when it was sent); the service latency
  // counts from the actual send and shows how much of the difference was client-side lateness.
  result.latency = result.completedAt - intendedStart;
  result.serviceLatency = result.completedAt - sentAt;
  return result;
}

async function runJob({ baseUrl, datasetSize }, index, intendedStart, results) {
  const slot = index % CYCLE_JOBS;
  if (slot < 8) {
    results.push(await sendRequest(baseUrl, 'GET', '/api/tasks', undefined, intendedStart));
  } else if (slot < 12) {
    results.push(
      await sendRequest(baseUrl, 'GET', '/api/tasks?status=todo', undefined, intendedStart),
    );
  } else if (slot < 16) {
    const id = 1 + ((index * 37) % datasetSize);
    results.push(await sendRequest(baseUrl, 'GET', `/api/tasks/${id}`, undefined, intendedStart));
  } else {
    const created = await sendRequest(
      baseUrl,
      'POST',
      '/api/tasks',
      { title: `Rate ${index}`, description: 'Temporary load-test task', status: 'todo' },
      intendedStart,
    );
    results.push(created);
    if (created.id !== undefined) {
      // The follow-up requests depend on the created id, so they start when the previous
      // response arrives (as in the closed-loop mode).
      const patch = await sendRequest(
        baseUrl,
        'PATCH',
        `/api/tasks/${created.id}`,
        { status: 'done' },
        performance.now(),
      );
      results.push(patch);
      results.push(
        await sendRequest(
          baseUrl,
          'DELETE',
          `/api/tasks/${created.id}`,
          undefined,
          performance.now(),
        ),
      );
    }
  }
}

/** Issues jobs on a fixed timetable for `durationSeconds`, then waits for the stragglers. */
export async function runRateLoad({ baseUrl, rate, durationSeconds, datasetSize }) {
  const jobsPerSecond = (rate * CYCLE_JOBS) / CYCLE_REQUESTS;
  const intervalMs = 1000 / jobsPerSecond;
  const context = { baseUrl, datasetSize };
  const results = [];
  const inFlight = new Set();
  const startedAt = performance.now();
  const windowEnd = startedAt + durationSeconds * 1000;
  let jobs = 0;
  for (let index = 0; startedAt + index * intervalMs < windowEnd; index += 1) {
    const intendedStart = startedAt + index * intervalMs;
    const wait = intendedStart - performance.now();
    if (wait > 1) {
      await sleep(wait);
    }
    const job = runJob(context, index, intendedStart, results).finally(() => inFlight.delete(job));
    inFlight.add(job);
    jobs += 1;
  }
  await Promise.race([Promise.allSettled([...inFlight]), sleep(DRAIN_TIMEOUT_MS)]);
  const incompleteJobs = inFlight.size;
  return { results, jobs, incompleteJobs, startedAt, windowEnd };
}

function buildReport({ load, rate, durationSeconds, datasetSize, label, repetition }) {
  const { results, jobs, incompleteJobs, startedAt, windowEnd } = load;
  const completedInWindow = results.filter((item) => item.completedAt <= windowEnd).length;
  const issuedInWindow = results.filter((item) => item.sentAt < windowEnd).length;
  const lastCompletion = Math.max(windowEnd, ...results.map((item) => item.completedAt));
  const byOperation = Object.fromEntries(
    ['list', 'filter', 'get', 'create', 'update', 'delete'].map((operation) => [
      operation,
      summarize(results.filter((item) => item.operation === operation).map((i) => i.latency)),
    ]),
  );
  return {
    label,
    repetition,
    mode: 'open-loop',
    targetRate: rate,
    durationSeconds,
    datasetSize,
    jobs,
    requests: results.length,
    offeredRps: round(issuedInWindow / durationSeconds, 2),
    // Requests answered inside the measurement window per second: what the server delivered.
    achievedRps: round(completedInWindow / durationSeconds, 2),
    rps: round(completedInWindow / durationSeconds, 2),
    byOperation,
    latencyMs: summarize(results.map((item) => item.latency)),
    serviceLatencyMs: summarize(results.map((item) => item.serviceLatency)),
    errors: results.filter(isFailure).length,
    errorBreakdown: results.filter(isFailure).reduce((counts, item) => {
      const key = item.error ?? `HTTP ${item.status}`;
      return { ...counts, [key]: (counts[key] ?? 0) + 1 };
    }, {}),
    incompleteJobs,
    elapsedMs: round(lastCompletion - startedAt, 2),
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startServerProcess(databasePath) {
  const port = await freePort();
  const databaseSamples = [];
  let stderrTail = '';
  const child = fork(serverEntry, [], {
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: databasePath,
      LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
    },
    execArgv: ['--import', probeModule],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let pending = '';
  child.stdout.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      try {
        const record = JSON.parse(line);
        if (record.layer === 'repository' && record.message === 'Database operation completed') {
          databaseSamples.push({ operation: record.operation, durationMs: record.durationMs });
        }
      } catch {
        // Not a JSON log line.
      }
    }
  });
  child.stderr.on('data', (chunk) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-4000);
  });
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = performance.now() + 20_000;
  for (;;) {
    if (exited) {
      throw new Error(`Server process exited during startup. ${stderrTail}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1000) });
      await response.arrayBuffer();
      if (response.ok) {
        break;
      }
    } catch {
      // Not listening yet.
    }
    if (performance.now() > deadline) {
      child.kill();
      throw new Error(`Server did not become ready in 20 s. ${stderrTail}`);
    }
    await sleep(100);
  }

  const ask = (type, expected) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No ${expected} from server probe`)), 5000);
      const onMessage = (message) => {
        if (message?.type === expected) {
          clearTimeout(timer);
          child.off('message', onMessage);
          resolve(message);
        }
      };
      child.on('message', onMessage);
      child.send({ type });
    });

  return {
    baseUrl,
    databaseSamples,
    beginProbe: () => ask('probe:begin', 'probe:ready'),
    endProbe: () => ask('probe:end', 'probe:result'),
    async stop() {
      if (exited) {
        return;
      }
      child.disconnect?.();
      child.kill('SIGTERM');
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(5000)]);
      if (!exited) {
        child.kill('SIGKILL');
      }
    },
  };
}

function databaseOperationReport(samples) {
  return Object.fromEntries(
    ['findAll', 'findById', 'create', 'update', 'remove'].map((operation) => {
      const { count, mean, p95, max } = summarize(
        samples.filter((sample) => sample.operation === operation).map((s) => s.durationMs),
      );
      return [operation, { count, mean, p95, max }];
    }),
  );
}

export async function runRateMode({
  label,
  rate,
  durationSeconds,
  datasetSize,
  repetitions,
  warmupSeconds,
}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-manager-rate-'));
  const databasePath = path.join(directory, 'rate.db');
  const { createDatabase } = await import('../../src/config/database.js');
  const db = createDatabase(databasePath);
  const insert = db.prepare(
    'INSERT INTO tasks(title, description, status, deadline) VALUES (?, ?, ?, ?)',
  );
  db.transaction((count) => {
    for (let index = 0; index < count; index += 1) {
      insert.run(
        `Seed task ${index + 1}`,
        'Performance dataset',
        ['todo', 'in_progress', 'done'][index % 3],
        null,
      );
    }
  })(datasetSize);
  db.close();

  const server = await startServerProcess(databasePath);
  const runs = [];
  try {
    for (let repetition = 1; repetition <= repetitions; repetition += 1) {
      if (warmupSeconds > 0) {
        await runRateLoad({
          baseUrl: server.baseUrl,
          rate,
          durationSeconds: warmupSeconds,
          datasetSize,
        });
      }
      const databaseSampleStart = server.databaseSamples.length;
      await server.beginProbe();
      const load = await runRateLoad({
        baseUrl: server.baseUrl,
        rate,
        durationSeconds,
        datasetSize,
      });
      const probe = await server.endProbe();
      const report = {
        ...buildReport({ load, rate, durationSeconds, datasetSize, label, repetition }),
        databaseOperationMs: databaseOperationReport(
          server.databaseSamples.slice(databaseSampleStart),
        ),
        cpu: probe.cpu,
        memory: probe.memory,
        eventLoopDelayMs: probe.eventLoopDelayMs,
      };
      runs.push(report);
      process.stdout.write(`${JSON.stringify(report)}\n`);
    }
    const outDir = path.resolve('reports/performance');
    fs.mkdirSync(outDir, { recursive: true });
    const output = path.join(
      outDir,
      `${label}-${new Date().toISOString().replaceAll(':', '-')}.json`,
    );
    const configuration = {
      mode: 'open-loop',
      server: 'separate process',
      rate,
      durationSeconds,
      warmupSeconds,
      datasetSize,
      repetitions,
    };
    fs.writeFileSync(
      output,
      `${JSON.stringify({ runtime: process.version, platform: `${os.platform()}-${os.arch()}`, generatedAt: new Date().toISOString(), configuration, runs }, null, 2)}\n`,
    );
    process.stdout.write(`Saved ${output}\n`);
  } finally {
    await server.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
