import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-manager-e2e-'));
const databasePath = path.join(directory, 'e2e.sqlite');
let child;
let baseUrl;
let output = '';
let errorOutput = '';
let exitPromise;
let exitResult;

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function startServer(port) {
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DATABASE_PATH: databasePath, LOG_LEVEL: 'debug' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (errorOutput += chunk));
  exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exitResult = { code, signal };
      resolve(exitResult);
    });
  });
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (exitResult) {
      throw new Error(`Server exited early: ${errorOutput}\n${output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok) {
        return response;
      }
    } catch {
      // The child process may still be binding its port.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not become healthy. stderr: ${errorOutput}`);
}

async function stopServer() {
  if (!child || exitResult) {
    return;
  }
  child.kill('SIGTERM');
  await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 5000))]);
  if (!exitResult) {
    child.kill('SIGKILL');
    await exitPromise;
  }
}

function request(method, route, body) {
  return fetch(`${baseUrl}${route}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
}

describe('real-server end-to-end', () => {
  beforeAll(async () => {
    const port = await findFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    startServer(port);
    const health = await waitForHealth();
    expect(await health.json()).toMatchObject({ status: 'ok', application: 'Task Manager' });
    expect(health.headers.get('x-request-id')).toBeTruthy();
  }, 10000);

  afterAll(async () => {
    await stopServer();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test('completes task creation, retrieval, partial update, filtering and deletion', async () => {
    const createdResponse = await request('POST', '/api/tasks', {
      title: 'E2E lifecycle',
      description: 'Created by a child server',
    });
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json();
    expect(created).toMatchObject({ title: 'E2E lifecycle', status: 'todo' });
    expect(Number.isInteger(created.id)).toBe(true);

    const fetched = await request('GET', `/api/tasks/${created.id}`);
    expect(fetched.status).toBe(200);
    expect(await fetched.json()).toMatchObject({ id: created.id, title: 'E2E lifecycle' });

    const updated = await request('PATCH', `/api/tasks/${created.id}`, { status: 'done' });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ id: created.id, status: 'done' });

    const list = await (await request('GET', '/api/tasks')).json();
    expect(list.some((task) => task.id === created.id)).toBe(true);
    const filtered = await (await request('GET', '/api/tasks?status=done')).json();
    expect(filtered.map((task) => task.id)).toContain(created.id);

    const deleted = await request('DELETE', `/api/tasks/${created.id}`);
    expect(deleted.status).toBe(204);
    expect((await request('GET', `/api/tasks/${created.id}`)).status).toBe(404);
  });

  test('rejects invalid input without persisting a row and returns 404 for missing IDs', async () => {
    const before = await (await request('GET', '/api/tasks')).json();
    const invalid = await request('POST', '/api/tasks', { title: '   ' });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'Task title is required' });
    const after = await (await request('GET', '/api/tasks')).json();
    expect(after).toHaveLength(before.length);
    expect((await request('GET', '/api/tasks/99999999')).status).toBe(404);
  });

  test('continues serving requests after a controlled validation failure', async () => {
    expect((await request('POST', '/api/tasks', { title: '' })).status).toBe(400);
    const health = await request('GET', '/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok' });
  });

  test('stops on SIGTERM and releases the SQLite database', async () => {
    expect(fs.existsSync(databasePath)).toBe(true);
    child.kill('SIGTERM');
    await exitPromise;

    if (process.platform === 'win32') {
      // Windows has no real SIGTERM: child.kill() terminates the process immediately, so the
      // server's graceful-shutdown handler never runs. Only the end state is checked there.
      expect(exitResult.code === 0 || exitResult.signal === 'SIGTERM').toBe(true);
    } else {
      expect(exitResult).toEqual({ code: 0, signal: null });
      expect(output).toContain('Shutdown completed');
    }

    // A second SQLite connection can open the same file after process shutdown.
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(databasePath);
    expect(db.prepare('SELECT COUNT(*) AS count FROM tasks').get().count).toBeGreaterThanOrEqual(0);
    db.close();
    await expect(
      fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(500) }),
    ).rejects.toThrow();
  });
});
