import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { createDatabase } from '../../src/config/database.js';
import { DatabaseError } from '../../src/errors/app-errors.js';
import { createLogger } from '../../src/logging/logger.js';
import { createTaskRepository } from '../../src/repositories/task.repository.js';

let db;
let logs;
let repository;

beforeEach(() => {
  logs = [];
  db = createDatabase(':memory:');
  repository = createTaskRepository({
    db,
    logger: createLogger({ level: 'debug', write: (line) => logs.push(JSON.parse(line)) }),
  });
});

afterEach(() => {
  if (db.open) {
    db.close();
  }
});

function newTask(overrides = {}) {
  return { title: 'Task', description: '', status: 'todo', deadline: null, ...overrides };
}

describe('Task repository', () => {
  test('creates and reads a task', () => {
    const created = repository.create(newTask({ title: 'First', deadline: '2026-12-31' }));

    expect(created).toMatchObject({
      id: 1,
      title: 'First',
      status: 'todo',
      deadline: '2026-12-31',
    });
    expect(repository.findById(created.id)).toEqual(created);
    expect(repository.findById(999)).toBeUndefined();
  });

  test('lists tasks newest first and filters by status', () => {
    repository.create(newTask({ title: 'A', status: 'todo' }));
    repository.create(newTask({ title: 'B', status: 'done' }));

    expect(repository.findAll().map((task) => task.title)).toEqual(['B', 'A']);
    expect(repository.findAll('done').map((task) => task.title)).toEqual(['B']);
  });

  test('merges partial updates with the current row', () => {
    const { id } = repository.create(newTask({ title: 'Keep', deadline: '2026-12-31' }));

    const updated = repository.update(id, { status: 'done' });

    expect(updated).toMatchObject({ title: 'Keep', status: 'done', deadline: '2026-12-31' });
    expect(repository.update(id, { deadline: null }).deadline).toBeNull();
  });

  test('returns null when updating a missing task', () => {
    expect(repository.update(999, { status: 'done' })).toBeNull();
  });

  test('removes tasks and reports whether a row was deleted', () => {
    const { id } = repository.create(newTask());

    expect(repository.remove(id)).toBe(true);
    expect(repository.remove(id)).toBe(false);
  });

  test('rolls back and wraps database errors', () => {
    const { id } = repository.create(newTask({ title: 'Stable' }));

    expect(() => repository.update(id, { status: 'invalid' })).toThrow(DatabaseError);
    expect(repository.findById(id)).toMatchObject({ title: 'Stable', status: 'todo' });
  });

  test('wraps errors from a closed connection without leaking the cause message', () => {
    db.close();

    let thrown;

    try {
      repository.findAll();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(DatabaseError);
    expect(thrown.message).toBe('Database error');
    expect(thrown.cause.message).toContain('not open');
  });

  test('logs the start, result and duration of every database operation', () => {
    const { id } = repository.create(newTask({ title: 'Secret title' }));
    logs.length = 0;

    repository.update(id, { status: 'done' });

    expect(logs.map((entry) => [entry.level, entry.message])).toEqual([
      ['debug', 'Database operation started'],
      ['info', 'Database operation completed'],
    ]);
    expect(logs[1]).toMatchObject({
      layer: 'repository',
      operation: 'update',
      taskId: id,
      fields: ['status'],
      found: true,
    });
    expect(typeof logs[1].durationMs).toBe('number');
  });

  test('logs failures and never logs task content', () => {
    repository.create(newTask({ title: 'Secret title', description: 'Secret text' }));
    db.exec('DROP TABLE tasks');

    expect(() => repository.findAll()).toThrow(DatabaseError);

    const serialized = JSON.stringify(logs);

    expect(logs.some((entry) => entry.level === 'error' && entry.operation === 'findAll')).toBe(
      true,
    );
    expect(serialized).not.toContain('Secret title');
    expect(serialized).not.toContain('Secret text');
  });
});
