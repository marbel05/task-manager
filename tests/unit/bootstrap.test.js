import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { startServer } from '../../src/bootstrap.js';
import { createShutdownHandler } from '../../src/lifecycle/shutdown.js';
import { createLogger } from '../../src/logging/logger.js';

let directory;
let logs;
let logger;
const started = [];

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-manager-boot-'));
  logs = [];
  logger = createLogger({ level: 'debug', write: (line) => logs.push(JSON.parse(line)) });
});

afterEach(async () => {
  for (const { server, db } of started.splice(0)) {
    await new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    });

    if (db.open) {
      db.close();
    }
  }

  fs.rmSync(directory, { recursive: true, force: true });
});

async function start(options = {}) {
  const result = await startServer({ port: 0, databasePath: ':memory:', logger, ...options });

  started.push(result);

  return result;
}

describe('startServer', () => {
  test('initializes the database, checks it and only then accepts requests', async () => {
    const { server, db } = await start();

    expect(db.open).toBe(true);
    expect(server.listening).toBe(true);

    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);

    expect(response.status).toBe(200);
    expect(logs.map((record) => record.message).slice(0, 3)).toEqual([
      'Startup started',
      'Database initialized',
      'Task Manager API started',
    ]);
    expect(logs[1]).toMatchObject({ check: 'SELECT 1' });
  });

  test('serves the API from the database it created', async () => {
    const { server } = await start({ databasePath: path.join(directory, 'tasks.db') });
    const base = `http://127.0.0.1:${server.address().port}`;

    const created = await fetch(`${base}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Over HTTP' }),
    });
    const list = await (await fetch(`${base}/api/tasks`)).json();

    expect(created.status).toBe(201);
    expect(list.map((task) => task.title)).toEqual(['Over HTTP']);
    expect(fs.existsSync(path.join(directory, 'tasks.db'))).toBe(true);
  });

  test('does not start when the database cannot be initialized', async () => {
    await expect(start({ databasePath: directory })).rejects.toThrow();

    const failure = logs.find((record) => record.message === 'Startup failed');

    expect(failure).toMatchObject({ level: 'error' });
    expect(logs.some((record) => record.message === 'Task Manager API started')).toBe(false);
    expect(started).toHaveLength(0);
  });

  test('does not run when the port is already in use', async () => {
    const blocker = net.createServer();

    await new Promise((resolve) => blocker.listen(0, resolve));

    try {
      await expect(
        startServer({
          port: blocker.address().port,
          databasePath: path.join(directory, 'tasks.db'),
          logger,
        }),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });

      expect(logs.some((record) => record.message === 'Startup failed')).toBe(true);
      expect(logs.some((record) => record.message === 'Task Manager API started')).toBe(false);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  test('every startup and shutdown record has a businessProcessId', async () => {
    const result = await start();
    const exit = jest.fn();
    const shutdown = createShutdownHandler({ ...result, logger, exit });

    await shutdown('SIGTERM');

    expect(exit).toHaveBeenCalledWith(0);
    expect(result.server.listening).toBe(false);
    expect(result.db.open).toBe(false);

    expect(logs).toHaveLength(5);
    logs.forEach((record) => {
      expect(typeof record.businessProcessId).toBe('string');
      expect(record.userId).toBe('system');
    });
    expect(
      logs.filter((record) => record.businessProcessId.startsWith('startup-')).length,
    ).toBeGreaterThanOrEqual(3);
    expect(logs.filter((record) => record.businessProcessId.startsWith('shutdown-'))).toHaveLength(
      2,
    );
  });
});
