import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * Smoke tests: start the real server processes and talk to them over HTTP.
 * 1. The main application on a temporary SQLite database (never the real data/tasks.db).
 * 2. The static prototype (no database at all).
 */

const GRACEFUL_SIGNALS = process.platform !== 'win32';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function print(message) {
  process.stdout.write(`${message}\n`);
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Smoke test failed: ${message}`);
  }
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();

    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();

      probe.close(() => resolve(port));
    });
  });
}

function startProcess(script, env) {
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { child, output: '', errorOutput: '', exit: null };

  child.stdout.on('data', (chunk) => {
    state.output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    state.errorOutput += chunk;
  });
  state.exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      state.exit = { code, signal };
      resolve(state.exit);
    });
  });

  return state;
}

async function waitForHealth(state, baseUrl) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (state.exit) {
      throw new Error(`Server exited before becoming available: ${state.errorOutput}`);
    }

    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1000) });

      if (response.ok) {
        return response;
      }
    } catch {
      // The server may still be starting.
    }

    await delay(250);
  }

  throw new Error('Smoke test failed: /health did not return a successful response.');
}

async function stopProcess(state) {
  if (!state.exit) {
    state.child.kill('SIGTERM');
  }

  await Promise.race([state.exited, delay(5000)]);

  if (!state.exit) {
    state.child.kill('SIGKILL');
    await state.exited;
  }
}

function request(baseUrl, method, route, body) {
  return fetch(`${baseUrl}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
}

async function checkCrud(baseUrl, { expectedInitialCount }) {
  const list = await (await request(baseUrl, 'GET', '/api/tasks')).json();

  assert(list.length === expectedInitialCount, `expected ${expectedInitialCount} initial tasks`);

  const created = await request(baseUrl, 'POST', '/api/tasks', { title: 'Smoke task' });
  const task = await created.json();

  assert(created.status === 201 && task.title === 'Smoke task', 'POST /api/tasks must return 201');

  const fetched = await request(baseUrl, 'GET', `/api/tasks/${task.id}`);

  assert(fetched.status === 200, 'GET /api/tasks/:id must return 200');

  const updated = await request(baseUrl, 'PATCH', `/api/tasks/${task.id}`, { status: 'done' });

  assert(
    updated.status === 200 && (await updated.json()).status === 'done',
    'PATCH /api/tasks/:id must update the task',
  );

  const filtered = await (await request(baseUrl, 'GET', '/api/tasks?status=done')).json();

  assert(
    filtered.some((item) => item.id === task.id),
    'filter by status must include the updated task',
  );

  const invalid = await request(baseUrl, 'POST', '/api/tasks', { title: '' });

  assert(invalid.status === 400, 'invalid input must return 400');

  const deleted = await request(baseUrl, 'DELETE', `/api/tasks/${task.id}`);

  assert(deleted.status === 204, 'DELETE /api/tasks/:id must return 204');
  assert(
    (await request(baseUrl, 'GET', `/api/tasks/${task.id}`)).status === 404,
    'deleted task must return 404',
  );
}

function checkLogs(state, name) {
  const records = state.output
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  assert(records.length > 0, `${name} must write structured logs`);
  records.forEach((record) => {
    assert(
      typeof record.businessProcessId === 'string' && record.businessProcessId.length > 0,
      `${name} log record without businessProcessId: ${JSON.stringify(record)}`,
    );
  });

  return records;
}

async function checkGracefulShutdown(state, name) {
  await stopProcess(state);

  if (!GRACEFUL_SIGNALS) {
    // Windows terminates the process without running signal handlers.
    return;
  }

  assert(state.exit?.code === 0, `${name} must exit with code 0 after SIGTERM`);

  const messages = checkLogs(state, name).map((record) => record.message);

  assert(messages.includes('Shutdown completed'), `${name} must log "Shutdown completed"`);
}

async function smokeMainApplication() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-manager-smoke-'));
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const state = startProcess('src/server.js', {
    PORT: String(port),
    DATABASE_PATH: path.join(directory, 'smoke.db'),
  });

  try {
    const health = await waitForHealth(state, baseUrl);
    const body = await health.json();

    assert(body.status === 'ok' && body.application === 'Task Manager', 'unexpected /health body');
    assert(Boolean(health.headers.get('x-request-id')), '/health must return X-Request-Id');

    await checkCrud(baseUrl, { expectedInitialCount: 0 });
    await checkGracefulShutdown(state, 'main application');
    assert(fs.existsSync(path.join(directory, 'smoke.db')), 'the SQLite file must be created');

    print('Smoke test passed: main application (SQLite, CRUD, structured logs, shutdown).');
  } finally {
    await stopProcess(state);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function smokeStaticPrototype() {
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const state = startProcess('src/prototypes/static-server.js', { PORT: String(port) });

  try {
    const health = await waitForHealth(state, baseUrl);
    const body = await health.json();

    assert(body.mode === 'static-prototype', 'the prototype must report its mode');

    await checkCrud(baseUrl, { expectedInitialCount: 3 });
    await checkGracefulShutdown(state, 'static prototype');

    print('Smoke test passed: static prototype (static data, CRUD, structured logs, shutdown).');
  } finally {
    await stopProcess(state);
  }
}

try {
  await smokeMainApplication();
  await smokeStaticPrototype();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
