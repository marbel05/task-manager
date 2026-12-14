import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
  DatabaseBusyError,
  DatabaseError,
  IdempotencyConflictError,
} from '../../src/errors/app-errors.js';
import { createLogger } from '../../src/logging/logger.js';
import { createTaskRepository } from '../../src/repositories/task.repository.js';

/**
 * A recording fake of the better-sqlite3 surface used by the repository.
 * Statements are routed by SQL text; every call is recorded in `calls`.
 * It deliberately has no real transaction semantics: rollback against a real
 * database is covered by the integration tests.
 */
function createFakeDb(handlers = {}) {
  const calls = [];
  const defaults = {
    all: () => [],
    get: () => undefined,
    run: () => ({ changes: 0, lastInsertRowid: 0 }),
  };
  const nameFor = (sql) => {
    if (sql.includes('SELECT request_hash')) {
      return 'findIdempotency';
    }
    if (sql.includes('INSERT INTO idempotency_records')) {
      return 'saveIdempotency';
    }
    if (sql.includes('INSERT INTO tasks')) {
      return 'insert';
    }
    if (sql.includes('UPDATE tasks')) {
      return 'update';
    }
    if (sql.includes('DELETE FROM tasks')) {
      return 'remove';
    }
    if (sql.includes('WHERE status')) {
      return 'findByStatus';
    }
    if (sql.includes('WHERE id')) {
      return 'findById';
    }
    return 'findAll';
  };

  const db = {
    prepare(sql) {
      const name = nameFor(sql);
      const wrap =
        (method) =>
        (...args) => {
          calls.push({ name, method, args });
          return (handlers[name]?.[method] ?? defaults[method])(...args);
        };

      return { all: wrap('all'), get: wrap('get'), run: wrap('run') };
    },
    transaction(fn) {
      const execute = (...args) => fn(...args);
      execute.immediate = (...args) => fn(...args);
      return execute;
    },
  };

  return { db, calls, called: (name) => calls.filter((call) => call.name === name) };
}

function busy(code = 'SQLITE_BUSY') {
  return Object.assign(new Error('locked'), { code });
}

/** Throws `error` for the first `times` calls, then delegates to `then`. */
function failTimes(times, error, then) {
  let remaining = times;

  return (...args) => {
    if (remaining > 0) {
      remaining -= 1;
      throw error;
    }

    return then(...args);
  };
}

let logs;
let sleeps;

function makeRepository(db, retry) {
  return createTaskRepository({
    db,
    logger: createLogger({ level: 'debug', write: (line) => logs.push(JSON.parse(line)) }),
    retry: { sleep: (ms) => sleeps.push(ms), ...retry },
  });
}

function capture(action) {
  try {
    action();
  } catch (error) {
    return error;
  }

  return undefined;
}

const taskInput = { title: 'T', description: 'D', status: 'todo', deadline: null };
const storedRow = { id: 1, ...taskInput };

beforeEach(() => {
  logs = [];
  sleeps = [];
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('retry configuration', () => {
  test('defaults to 3 attempts with a 20 ms linear back-off', () => {
    const { db } = createFakeDb({ findAll: { all: failTimes(2, busy(), () => []) } });

    expect(makeRepository(db).findAll()).toEqual([]);
    expect(sleeps).toEqual([20, 40]);
  });

  test('gives up after the default 3 attempts', () => {
    const { db, called } = createFakeDb({ findAll: { all: failTimes(99, busy(), () => []) } });

    const error = capture(() => makeRepository(db).findAll());

    expect(error).toBeInstanceOf(DatabaseBusyError);
    expect(called('findAll')).toHaveLength(3);
    expect(sleeps).toEqual([20, 40]);
  });

  test('caps maxAttempts at 5', () => {
    const { db, called } = createFakeDb({ findAll: { all: failTimes(99, busy(), () => []) } });

    const error = capture(() => makeRepository(db, { maxAttempts: 99 }).findAll());

    expect(error).toBeInstanceOf(DatabaseBusyError);
    expect(called('findAll')).toHaveLength(5);
    expect(sleeps).toHaveLength(4);
  });

  test('succeeds on the 5th attempt when maxAttempts is capped at 5', () => {
    const { db } = createFakeDb({ findAll: { all: failTimes(4, busy(), () => []) } });

    expect(makeRepository(db, { maxAttempts: 99 }).findAll()).toEqual([]);
  });

  test.each([0, -3, 1])(
    'never retries when maxAttempts is %d (floor of 1 attempt)',
    (maxAttempts) => {
      const { db, called } = createFakeDb({ findAll: { all: failTimes(1, busy(), () => []) } });

      const error = capture(() => makeRepository(db, { maxAttempts }).findAll());

      expect(error).toBeInstanceOf(DatabaseBusyError);
      expect(called('findAll')).toHaveLength(1);
      expect(sleeps).toEqual([]);
    },
  );

  test('caps baseDelayMs at 250 ms', () => {
    const { db } = createFakeDb({ findAll: { all: failTimes(2, busy(), () => []) } });

    makeRepository(db, { baseDelayMs: 9999 }).findAll();

    expect(sleeps).toEqual([250, 500]);
  });

  test.each([0, -5])('uses no delay when baseDelayMs is %d', (baseDelayMs) => {
    const { db } = createFakeDb({ findAll: { all: failTimes(2, busy(), () => []) } });

    makeRepository(db, { baseDelayMs }).findAll();

    expect(sleeps).toEqual([0, 0]);
  });

  test('waits with the built-in delay when no sleep function is injected', () => {
    const { db } = createFakeDb({ findAll: { all: failTimes(1, busy(), () => []) } });
    const repository = createTaskRepository({
      db,
      logger: createLogger({ level: 'silent' }),
      retry: { baseDelayMs: 30 },
    });
    const startedAt = Date.now();

    expect(repository.findAll()).toEqual([]);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(25);
  });
});

describe('which errors are retried', () => {
  test.each([
    'SQLITE_BUSY',
    'SQLITE_BUSY_SNAPSHOT',
    'SQLITE_BUSY_RECOVERY',
    'SQLITE_LOCKED',
    'SQLITE_LOCKED_SHAREDCACHE',
    'SQLITE_LOCKED_VTAB',
  ])('treats %s as a busy condition and retries a read', (code) => {
    const { db } = createFakeDb({ findById: { get: failTimes(1, busy(code), () => storedRow) } });

    expect(makeRepository(db).findById(1)).toEqual(storedRow);
    expect(sleeps).toEqual([20]);
  });

  test.each([
    ['a constraint violation', Object.assign(new Error('x'), { code: 'SQLITE_CONSTRAINT' })],
    ['an error without a code', new Error('x')],
    ['a numeric code', Object.assign(new Error('x'), { code: 5 })],
    ['a lower-case busy code', Object.assign(new Error('x'), { code: 'sqlite_busy' })],
    [
      'a code that only contains the busy prefix',
      Object.assign(new Error('x'), { code: 'X_SQLITE_BUSY' }),
    ],
    [
      'a code that only contains the locked name as a suffix',
      Object.assign(new Error('x'), { code: 'X_SQLITE_LOCKED' }),
    ],
  ])('does not retry %s and wraps it as DatabaseError', (_label, error) => {
    const { db, called } = createFakeDb({ findAll: { all: failTimes(99, error, () => []) } });

    const thrown = capture(() => makeRepository(db).findAll());

    expect(thrown).toBeInstanceOf(DatabaseError);
    expect(thrown.status).toBe(500);
    expect(thrown.code).toBe('DATABASE_ERROR');
    expect(thrown.message).toBe('Database error');
    expect(thrown.cause).toBe(error);
    expect(called('findAll')).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  test('wraps an exhausted busy error as DatabaseBusyError that keeps the cause', () => {
    const cause = busy();
    const { db } = createFakeDb({ findAll: { all: failTimes(99, cause, () => []) } });

    const thrown = capture(() => makeRepository(db).findAll());

    expect(thrown).toBeInstanceOf(DatabaseBusyError);
    expect(thrown.status).toBe(503);
    expect(thrown.code).toBe('DATABASE_BUSY');
    expect(thrown.message).toBe('Database is busy');
    expect(thrown.cause).toBe(cause);
  });

  test('does not retry writes that are not safe to repeat, but still reports them as busy', () => {
    const cases = [
      [
        'update',
        { findById: { get: () => storedRow }, update: { run: failTimes(99, busy(), () => ({})) } },
        (r) => r.update(1, { status: 'done' }),
      ],
      ['remove', { remove: { run: failTimes(99, busy(), () => ({})) } }, (r) => r.remove(1)],
      [
        'insert',
        { insert: { run: failTimes(99, busy(), () => ({})) } },
        (r) => r.create(taskInput),
      ],
    ];

    for (const [, handlers, action] of cases) {
      const { db } = createFakeDb(handlers);
      const thrown = capture(() => action(makeRepository(db)));

      expect(thrown).toBeInstanceOf(DatabaseBusyError);
    }

    expect(sleeps).toEqual([]);
    expect(logs.filter((line) => line.message === 'Database operation retrying')).toHaveLength(0);
  });

  test('retries a keyed create but not an unkeyed one', () => {
    const keyed = createFakeDb({
      insert: { run: failTimes(1, busy(), () => ({ lastInsertRowid: 1 })) },
      findById: { get: () => storedRow },
    });

    expect(makeRepository(keyed.db).create(taskInput, { idempotencyKey: 'k' })).toMatchObject({
      replayed: false,
    });
    expect(sleeps).toEqual([20]);

    const unkeyed = createFakeDb({
      insert: { run: failTimes(1, busy(), () => ({ lastInsertRowid: 1 })) },
    });

    expect(capture(() => makeRepository(unkeyed.db).create(taskInput))).toBeInstanceOf(
      DatabaseBusyError,
    );
    expect(sleeps).toEqual([20]);
  });

  test('logs each retry as a warning with the attempt counters and the final failure as an error', () => {
    const { db } = createFakeDb({ findAll: { all: failTimes(99, busy(), () => []) } });

    capture(() => makeRepository(db, { maxAttempts: 3 }).findAll());

    const warnings = logs.filter((line) => line.level === 'warn');

    expect(warnings.map((line) => line.attempt)).toEqual([1, 2]);
    expect(warnings[0]).toMatchObject({
      message: 'Database operation retrying',
      layer: 'repository',
      operation: 'findAll',
      maxAttempts: 3,
    });
    expect(logs.find((line) => line.level === 'error')).toMatchObject({
      message: 'Database operation failed',
      operation: 'findAll',
      attempts: 3,
    });
  });
});

describe('idempotent create contract', () => {
  const hashOf = (task) => createHash('sha256').update(JSON.stringify(task)).digest('hex');

  test('stores the task and the idempotency record together and returns a fresh result', () => {
    const { db, called } = createFakeDb({
      insert: { run: () => ({ lastInsertRowid: 1 }) },
      findById: { get: () => storedRow },
    });

    const result = makeRepository(db).create(taskInput, { idempotencyKey: 'key-1', userId: 'u1' });

    expect(result).toEqual({ task: storedRow, replayed: false });
    expect(called('findIdempotency')[0].args).toEqual(['u1', 'key-1']);
    expect(called('insert')[0].args).toEqual(['T', 'D', 'todo', null]);
    expect(called('saveIdempotency')[0].args).toEqual([
      'u1',
      'key-1',
      hashOf(taskInput),
      JSON.stringify(storedRow),
      1,
    ]);
  });

  test('scopes a key to the system user by default', () => {
    const { db, called } = createFakeDb({
      insert: { run: () => ({ lastInsertRowid: 1 }) },
      findById: { get: () => storedRow },
    });

    makeRepository(db).create(taskInput, { idempotencyKey: 'key-1' });

    expect(called('findIdempotency')[0].args).toEqual(['system', 'key-1']);
    expect(called('saveIdempotency')[0].args[0]).toBe('system');
  });

  test('replays the stored response for the same key and payload without inserting', () => {
    const { db, called } = createFakeDb({
      findIdempotency: {
        get: () => ({ request_hash: hashOf(taskInput), response_json: JSON.stringify(storedRow) }),
      },
    });

    const result = makeRepository(db).create(taskInput, { idempotencyKey: 'key-1' });

    expect(result).toEqual({ task: storedRow, replayed: true });
    expect(called('insert')).toHaveLength(0);
    expect(called('saveIdempotency')).toHaveLength(0);
  });

  test('rejects the same key with another payload using the unwrapped conflict error', () => {
    const { db, called } = createFakeDb({
      findIdempotency: {
        get: () => ({
          request_hash: hashOf({ ...taskInput, title: 'Other' }),
          response_json: '{}',
        }),
      },
    });

    const thrown = capture(() => makeRepository(db).create(taskInput, { idempotencyKey: 'key-1' }));

    expect(thrown).toBeInstanceOf(IdempotencyConflictError);
    expect(thrown.status).toBe(409);
    expect(thrown.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(called('insert')).toHaveLength(0);
    expect(sleeps).toEqual([]);
  });

  test.each([undefined, ''])('ignores idempotency entirely for the key %j', (idempotencyKey) => {
    const { db, called } = createFakeDb({
      insert: { run: () => ({ lastInsertRowid: 1 }) },
      findById: { get: () => storedRow },
    });

    const result = makeRepository(db).create(taskInput, { idempotencyKey });

    expect(result).toEqual(storedRow);
    expect(called('findIdempotency')).toHaveLength(0);
    expect(called('saveIdempotency')).toHaveLength(0);
  });

  test('reads the inserted row back with a numeric id even when SQLite reports a BigInt', () => {
    const { db, called } = createFakeDb({
      insert: { run: () => ({ lastInsertRowid: 7n }) },
      findById: { get: () => ({ ...storedRow, id: 7 }) },
    });

    makeRepository(db).create(taskInput);

    expect(called('findById')[0].args).toEqual([7]);
    expect(typeof called('findById')[0].args[0]).toBe('number');
  });

  test('logs the created id and replay flag for a keyed create', () => {
    const { db } = createFakeDb({
      insert: { run: () => ({ lastInsertRowid: 1 }) },
      findById: { get: () => storedRow },
    });

    makeRepository(db).create(taskInput, { idempotencyKey: 'key-1' });

    expect(logs.find((line) => line.message === 'Database operation completed')).toMatchObject({
      operation: 'create',
      idempotent: true,
      taskId: 1,
      replayed: false,
    });
  });
});

describe('statement routing and merge semantics', () => {
  test('lists with the unfiltered statement unless a status is given', () => {
    const { db, called } = createFakeDb({ findByStatus: { all: () => [storedRow] } });
    const repository = makeRepository(db);

    expect(repository.findAll()).toEqual([]);
    expect(repository.findAll('done')).toEqual([storedRow]);
    expect(called('findAll')).toHaveLength(1);
    expect(called('findByStatus')[0].args).toEqual(['done', 50, 0]);
  });

  test('keeps current values for omitted fields and writes the merged row in column order', () => {
    const { db, called } = createFakeDb({
      findById: { get: () => ({ ...storedRow, deadline: '2026-12-31' }) },
    });

    makeRepository(db).update(1, { status: 'done' });

    expect(called('update')[0].args).toEqual(['T', 'D', 'done', '2026-12-31', 1]);
  });

  test('lets an empty description and a null deadline overwrite the current values', () => {
    const { db, called } = createFakeDb({
      findById: { get: () => ({ ...storedRow, deadline: '2026-12-31' }) },
    });

    makeRepository(db).update(1, { description: '', deadline: null });

    expect(called('update')[0].args).toEqual(['T', '', 'todo', null, 1]);
  });

  test('overwrites every field when all are supplied', () => {
    const { db, called } = createFakeDb({ findById: { get: () => storedRow } });

    makeRepository(db).update(1, {
      title: 'N',
      description: 'ND',
      status: 'in_progress',
      deadline: '2027-01-01',
    });

    expect(called('update')[0].args).toEqual(['N', 'ND', 'in_progress', '2027-01-01', 1]);
  });

  test('returns null without writing when the task does not exist', () => {
    const { db, called } = createFakeDb();

    expect(makeRepository(db).update(5, { status: 'done' })).toBeNull();
    expect(called('update')).toHaveLength(0);
  });

  test('reports deletion by the number of changed rows', () => {
    const { db, called } = createFakeDb({
      remove: { run: (id) => ({ changes: id === 1 ? 1 : 0 }) },
    });
    const repository = makeRepository(db);

    expect(repository.remove(1)).toBe(true);
    expect(repository.remove(2)).toBe(false);
    expect(called('remove').map((call) => call.args)).toEqual([[1], [2]]);
  });

  test('logs the outcome of reads, updates and deletes', () => {
    const { db } = createFakeDb({
      findById: { get: () => storedRow },
      findByStatus: { all: () => [storedRow, storedRow] },
      remove: { run: () => ({ changes: 1 }) },
    });
    const repository = makeRepository(db);

    repository.findAll('done');
    repository.findById(1);
    repository.remove(1);

    const completed = logs.filter((line) => line.message === 'Database operation completed');

    expect(completed[0]).toMatchObject({ operation: 'findAll', statusFilter: 'done', rows: 2 });
    expect(completed[1]).toMatchObject({ operation: 'findById', taskId: 1, found: true });
    expect(completed[2]).toMatchObject({ operation: 'remove', taskId: 1, deleted: true });
  });

  test('logs the start of every operation with its name and every operation name is distinct', () => {
    const { db } = createFakeDb({
      findById: { get: () => storedRow },
      insert: { run: () => ({ lastInsertRowid: 1 }) },
    });
    const repository = makeRepository(db);

    repository.findAll();
    repository.findById(1);
    repository.create(taskInput);
    repository.update(1, { status: 'done' });
    repository.remove(1);

    const started = logs.filter((line) => line.message === 'Database operation started');

    expect(started.map((line) => line.operation)).toEqual([
      'findAll',
      'findById',
      'create',
      'update',
      'remove',
    ]);
    expect(started.every((line) => line.level === 'debug' && line.layer === 'repository')).toBe(
      true,
    );
  });
});

describe('duration measurement', () => {
  test('logs the elapsed time in milliseconds rounded to 3 decimals for success and failure', () => {
    // First reading is the start, the second is taken when the log record is built.
    const now = jest.spyOn(performance, 'now');
    now.mockReturnValueOnce(100).mockReturnValueOnce(100.123456);
    const { db } = createFakeDb({ findAll: { all: () => [] } });

    makeRepository(db).findAll();
    expect(logs.at(-1)).toMatchObject({
      message: 'Database operation completed',
      durationMs: 0.123,
    });

    logs.length = 0;
    now.mockReturnValueOnce(5).mockReturnValueOnce(7.5);
    const failing = createFakeDb({
      findAll: {
        all: () => {
          throw new Error('boom');
        },
      },
    });
    capture(() => makeRepository(failing.db).findAll());
    expect(logs.at(-1)).toMatchObject({ message: 'Database operation failed', durationMs: 2.5 });
  });
});

describe('non-Error throwables', () => {
  test.each([null, undefined, 'plain string', 42])(
    'wraps the thrown value %j as DatabaseError instead of crashing while classifying it',
    (thrown) => {
      const { db } = createFakeDb({
        findAll: {
          all: () => {
            throw thrown;
          },
        },
      });

      const error = capture(() => makeRepository(db).findAll());

      expect(error).toBeInstanceOf(DatabaseError);
      expect(error).not.toBeInstanceOf(TypeError);
      expect(error.cause).toBe(thrown);
    },
  );
});
