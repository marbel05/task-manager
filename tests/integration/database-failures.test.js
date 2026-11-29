import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/config/database.js';
import { DatabaseBusyError, DatabaseError } from '../../src/errors/app-errors.js';
import { createLogger } from '../../src/logging/logger.js';
import { createTaskRepository } from '../../src/repositories/task.repository.js';
import { createTestContext, flushLogs } from '../helpers/test-app.js';

let directory;
const openDatabases = [];

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-manager-test-'));
});

afterEach(() => {
  openDatabases.splice(0).forEach((db) => {
    if (db.open) {
      db.close();
    }
  });
  fs.rmSync(directory, { recursive: true, force: true });
});

function openDatabase(file, options) {
  const db = createDatabase(file, options);

  openDatabases.push(db);

  return db;
}

function silentLogger() {
  return createLogger({ level: 'silent' });
}

/**
 * Wraps a database so that the n-th read of a task by ID fails. Used to make the
 * last step of a transaction fail after earlier steps have already written data.
 */
function failingReadBack(db, failOnCall) {
  let calls = 0;

  return new Proxy(db, {
    get(target, property) {
      if (property === 'prepare') {
        return (sql) => {
          const statement = target.prepare(sql);

          if (sql.trim() !== 'SELECT * FROM tasks WHERE id = ?') {
            return statement;
          }

          return {
            get: (...parameters) => {
              calls += 1;

              if (calls === failOnCall) {
                throw new Error('read-back failed');
              }

              return statement.get(...parameters);
            },
          };
        };
      }

      const value = Reflect.get(target, property, target);

      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

describe('Transaction rollback', () => {
  test('create is rolled back when a later step of the transaction fails', () => {
    const db = openDatabase(':memory:');
    const repository = createTaskRepository({ db: failingReadBack(db, 1), logger: silentLogger() });

    expect(() =>
      repository.create({ title: 'Lost', description: '', status: 'todo', deadline: null }),
    ).toThrow(DatabaseError);

    expect(db.prepare('SELECT COUNT(*) AS total FROM tasks').get().total).toBe(0);
    expect(db.inTransaction).toBe(false);
  });

  test('update is rolled back when the read-back after the write fails', () => {
    const db = openDatabase(':memory:');

    db.prepare("INSERT INTO tasks (title, status) VALUES ('Original', 'todo')").run();

    // Call 1 reads the current row, call 2 is the read-back after UPDATE.
    const repository = createTaskRepository({ db: failingReadBack(db, 2), logger: silentLogger() });

    expect(() => repository.update(1, { title: 'Changed', status: 'done' })).toThrow(DatabaseError);

    expect(db.prepare('SELECT title, status FROM tasks WHERE id = 1').get()).toEqual({
      title: 'Original',
      status: 'todo',
    });
    expect(db.inTransaction).toBe(false);
  });

  test('the repository works normally after a rolled back transaction', () => {
    const db = openDatabase(':memory:');
    const failing = createTaskRepository({ db: failingReadBack(db, 1), logger: silentLogger() });
    const working = createTaskRepository({ db, logger: silentLogger() });

    expect(() =>
      failing.create({ title: 'A', description: '', status: 'todo', deadline: null }),
    ).toThrow();
    expect(
      working.create({ title: 'B', description: '', status: 'todo', deadline: null }),
    ).toMatchObject({ title: 'B' });
  });
});

describe('Database busy (transaction conflict between connections)', () => {
  test('returns 503 with Retry-After while another connection holds the write lock, then recovers', async () => {
    const file = path.join(directory, 'busy.db');
    const holder = openDatabase(file);
    const worker = openDatabase(file, { timeout: 50 });
    const context = createTestContext({ db: worker });

    holder.exec('BEGIN IMMEDIATE');

    const busy = await request(context.app).post('/api/tasks').send({ title: 'Blocked' });
    await flushLogs();

    expect(busy.status).toBe(503);
    expect(busy.headers['retry-after']).toBe('1');
    expect(busy.body).toEqual({ error: 'Database is busy' });

    const failure = context.logs.find((record) => record.message === 'Database operation failed');

    expect(failure).toMatchObject({ operation: 'create', businessProcessId: expect.any(String) });
    expect(failure.error.code).toMatch(/^SQLITE_BUSY/);

    // Nothing was written while the operation was blocked.
    holder.exec('ROLLBACK');
    expect(worker.prepare('SELECT COUNT(*) AS total FROM tasks').get().total).toBe(0);

    // A retry after the lock is released succeeds and creates exactly one task.
    const retry = await request(context.app).post('/api/tasks').send({ title: 'Blocked' });

    expect(retry.status).toBe(201);
    expect(worker.prepare('SELECT COUNT(*) AS total FROM tasks').get().total).toBe(1);
  });

  test('wraps SQLITE_BUSY into DatabaseBusyError and other failures into DatabaseError', () => {
    const file = path.join(directory, 'busy-repository.db');
    const holder = openDatabase(file);
    const worker = openDatabase(file, { timeout: 20 });
    const repository = createTaskRepository({ db: worker, logger: silentLogger() });

    holder.exec('BEGIN IMMEDIATE');

    let busyError;

    try {
      repository.remove(1);
    } catch (error) {
      busyError = error;
    }

    holder.exec('ROLLBACK');

    expect(busyError).toBeInstanceOf(DatabaseBusyError);
    expect(busyError).not.toBeInstanceOf(DatabaseError);
    expect(busyError.status).toBe(503);

    worker.close();

    expect(() => repository.findAll()).toThrow(DatabaseError);
  });
});

describe('Persistence in an isolated temporary database', () => {
  test('stores data in a temporary file and reads it back after reopening', () => {
    const file = path.join(directory, 'nested', 'tasks.db');
    const first = openDatabase(file);

    createTaskRepository({ db: first, logger: silentLogger() }).create({
      title: 'Persistent',
      description: '',
      status: 'done',
      deadline: '2026-12-31',
    });
    first.close();

    const second = openDatabase(file);
    const tasks = createTaskRepository({ db: second, logger: silentLogger() }).findAll();

    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ title: 'Persistent', status: 'done', deadline: '2026-12-31' });
  });

  test('the HTTP API works on a file database and survives a restart', async () => {
    const file = path.join(directory, 'api.db');
    const firstRun = createTestContext({ db: openDatabase(file) });

    await request(firstRun.app).post('/api/tasks').send({ title: 'Before restart' });
    firstRun.close();

    const secondRun = createTestContext({ db: openDatabase(file) });
    const response = await request(secondRun.app).get('/api/tasks');

    expect(response.body.map((task) => task.title)).toEqual(['Before restart']);
  });
});

describe('Responses never expose internals', () => {
  const originalEnvironment = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalEnvironment;
  });

  test.each(['production', 'development', 'test'])(
    'a 500 response has no stack trace or internal message when NODE_ENV=%s',
    async (environment) => {
      process.env.NODE_ENV = environment;

      const failingController = {
        getTasks: () => {
          throw new TypeError('secret internal detail at /srv/app/src/file.js:10');
        },
        getTask: () => {},
        createTask: () => {},
        updateTask: () => {},
        deleteTask: () => {},
      };
      const logs = [];
      const app = createApp({
        logger: createLogger({ write: (line) => logs.push(JSON.parse(line)) }),
        taskController: failingController,
      });

      const response = await request(app).get('/api/tasks');

      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: 'Internal server error' });
      expect(response.text).not.toMatch(/secret internal detail|stack|\.js:\d+|TypeError/);

      const logged = logs.find((record) => record.message === 'Request failed');

      expect(logged.error.stack).toContain('secret internal detail');
    },
  );

  test('a database failure response does not contain the SQLite message', async () => {
    const context = createTestContext();

    context.db.exec('DROP TABLE tasks');

    const response = await request(context.app).get('/api/tasks');

    expect(response.body).toEqual({ error: 'Database error' });
    expect(response.text).not.toMatch(/no such table|SQLITE|tasks/);
  });
});
