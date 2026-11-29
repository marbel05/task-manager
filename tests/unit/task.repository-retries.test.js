import { describe, expect, test } from '@jest/globals';
import { createTaskRepository } from '../../src/repositories/task.repository.js';
import { createLogger } from '../../src/logging/logger.js';

function busyError() {
  return Object.assign(new Error('locked'), { code: 'SQLITE_BUSY' });
}
function makeDb({ failCount }) {
  let failures = failCount;
  const statement = {
    all: () => {
      if (failures-- > 0) {
        throw busyError();
      }
      return [];
    },
    get: () => undefined,
    run: () => ({ changes: 0, lastInsertRowid: 0 }),
  };
  return {
    prepare: () => statement,
    transaction: (fn) =>
      Object.assign((...args) => fn(...args), { immediate: (...args) => fn(...args) }),
  };
}

function makeKeyedCreateDb() {
  let transactionAttempts = 0;
  const task = { id: 1, title: 'Retry task', description: '', status: 'todo', deadline: null };
  return {
    prepare(sql) {
      if (sql.includes('SELECT request_hash')) {
        return { get: () => undefined };
      }
      if (sql.includes('INSERT INTO tasks')) {
        return { run: () => ({ lastInsertRowid: 1 }) };
      }
      if (sql.includes('SELECT * FROM tasks WHERE id')) {
        return { get: () => task };
      }
      if (sql.includes('INSERT INTO idempotency_records')) {
        return { run: () => ({ changes: 1 }) };
      }
      return { all: () => [], get: () => undefined, run: () => ({ changes: 0 }) };
    },
    transaction(fn) {
      const execute = (...args) => fn(...args);
      execute.immediate = (...args) => {
        transactionAttempts += 1;
        if (transactionAttempts === 1) {
          throw busyError();
        }
        return fn(...args);
      };
      return execute;
    },
  };
}

const logger = createLogger({ level: 'silent', write: () => {} });

describe('bounded SQLite retries', () => {
  test('retries SQLITE_BUSY reads and succeeds within the configured limit', () => {
    const delays = [];
    const repository = createTaskRepository({
      db: makeDb({ failCount: 2 }),
      logger,
      retry: { maxAttempts: 3, baseDelayMs: 7, sleep: (ms) => delays.push(ms) },
    });
    expect(repository.findAll()).toEqual([]);
    expect(delays).toEqual([7, 14]);
  });
  test('retries a keyed create transaction after a rolled-back SQLITE_BUSY', () => {
    const delays = [];
    const repository = createTaskRepository({
      db: makeKeyedCreateDb(),
      logger,
      retry: { maxAttempts: 3, baseDelayMs: 9, sleep: (ms) => delays.push(ms) },
    });
    const result = repository.create(
      { title: 'Retry task', description: '', status: 'todo', deadline: null },
      { idempotencyKey: 'retry-key-0001', userId: 'system' },
    );
    expect(result).toMatchObject({ task: { id: 1 }, replayed: false });
    expect(delays).toEqual([9]);
  });

  test('returns DATABASE_BUSY after exhausting attempts', () => {
    const delays = [];
    const repository = createTaskRepository({
      db: makeDb({ failCount: 5 }),
      logger,
      retry: { maxAttempts: 3, baseDelayMs: 5, sleep: (ms) => delays.push(ms) },
    });
    expect(() => repository.findAll()).toThrow(
      expect.objectContaining({ code: 'DATABASE_BUSY', status: 503 }),
    );
    expect(delays).toEqual([5, 10]);
  });
});
