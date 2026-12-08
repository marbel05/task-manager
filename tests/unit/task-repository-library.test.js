import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTaskRepository } from '../../packages/task-repository/src/index.js';

const records = [];
const logger = {
  child: (bindings) => ({
    debug: (message, fields) => records.push({ level: 'debug', message, ...bindings, ...fields }),
    info: (message, fields) => records.push({ level: 'info', message, ...bindings, ...fields }),
    error: (message, fields) => records.push({ level: 'error', message, ...bindings, ...fields }),
  }),
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('task repository library contract', () => {
  test('requires an explicitly injected adapter', () => {
    expect(() => createTaskRepository()).toThrow('A task repository adapter must be injected');
    expect(() => createTaskRepository({ adapter: {}, logger })).toThrow(
      'Task repository adapter must implement findAll()',
    );
  });

  test('delegates every public operation to the injected adapter without changing its result', async () => {
    const task = { id: 7, title: 'Injected', description: '', status: 'todo', deadline: null };
    const adapter = {
      findAll: jest.fn(() => [task]),
      findById: jest.fn(() => task),
      create: jest.fn(async () => ({ task, replayed: false })),
      update: jest.fn(() => task),
      remove: jest.fn(() => true),
    };
    const repository = createTaskRepository({ adapter, logger });

    expect(repository).not.toBe(adapter);
    expect(Object.isFrozen(repository)).toBe(true);
    expect(repository.findAll('todo')).toEqual([task]);
    expect(repository.findById(7)).toBe(task);
    await expect(repository.create({ title: 'Injected' })).resolves.toEqual({
      task,
      replayed: false,
    });
    expect(repository.update(7, { status: 'done' })).toBe(task);
    expect(repository.remove(7)).toBe(true);
    expect(adapter.findAll).toHaveBeenCalledWith('todo');
    expect(adapter.findById).toHaveBeenCalledWith(7);
    expect(adapter.create).toHaveBeenCalledWith({ title: 'Injected' });
    expect(adapter.update).toHaveBeenCalledWith(7, { status: 'done' });
    expect(adapter.remove).toHaveBeenCalledWith(7);
  });

  test('owns common logging for synchronous and asynchronous adapter results', async () => {
    records.length = 0;
    const adapter = {
      findAll: () => [],
      findById: async () => null,
      create: () => ({ id: 1 }),
      update: () => null,
      remove: () => false,
    };
    const repository = createTaskRepository({ adapter, logger });

    expect(repository.findAll()).toEqual([]);
    await expect(repository.findById(3)).resolves.toBeNull();
    expect(records.map((record) => [record.level, record.message])).toEqual([
      ['debug', 'Database operation started'],
      ['info', 'Database operation completed'],
      ['debug', 'Database operation started'],
      ['info', 'Database operation completed'],
    ]);
    expect(records[1]).toMatchObject({ layer: 'repository', operation: 'findAll', rows: 0 });
    expect(records[3]).toMatchObject({ layer: 'repository', operation: 'findById', found: false });
  });

  test('logs adapter failures and preserves the thrown error', () => {
    records.length = 0;
    const failure = new Error('adapter failure');
    const adapter = {
      findAll: () => {
        throw failure;
      },
      findById() {},
      create() {},
      update() {},
      remove() {},
    };
    const repository = createTaskRepository({ adapter, logger });

    expect(() => repository.findAll()).toThrow(failure);
    expect(records.at(-1)).toMatchObject({
      level: 'error',
      message: 'Database operation failed',
      operation: 'findAll',
      error: failure,
    });
  });

  test('the library boundary does not import or construct database-specific adapters', () => {
    const source = fs.readFileSync(
      path.join(root, 'packages/task-repository/src/index.js'),
      'utf8',
    );
    expect(source).not.toMatch(/better-sqlite3|from\s+['"]pg['"]|createDatabase/);
  });
});
