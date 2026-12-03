import { describe, expect, test } from '@jest/globals';
import { createLogger } from '../../src/logging/logger.js';
import { createTaskRepository } from '../../src/repositories/task.repository.js';
import { createTaskService } from '../../src/services/task.service.js';
import { validateCreateTask } from '../../src/validation/task.validation.js';

/**
 * The idempotency fingerprint (request_hash) is stored in the database and compared on
 * later requests, possibly after the application has been upgraded. It is the SHA-256 of
 * JSON.stringify(<validated task>), so the property order produced by validateCreateTask
 * and the serialization are a persisted contract. These values are intentionally literal:
 * changing them makes every stored key of an older version look like a payload conflict.
 */
const GOLDEN = [
  {
    body: { title: 'T' },
    json: '{"title":"T","description":"","status":"todo","deadline":null}',
    hash: 'b9dc2240efb1b390433ae6a404f8e6a9449b729da1bcb3f485f4d14614e7dae9',
  },
  {
    body: {
      title: 'Write report',
      description: 'Q4',
      status: 'in_progress',
      deadline: '2026-12-31',
    },
    json: '{"title":"Write report","description":"Q4","status":"in_progress","deadline":"2026-12-31"}',
    hash: '18a7e726633905bc9d73663ebc9f14c2012d9448758097696a55948986cbb7c1',
  },
];

function createRecordingDb() {
  const saved = [];
  const statementFor = (sql) => ({
    all: () => [],
    get: () => (sql.includes('WHERE id') ? { id: 1 } : undefined),
    run: (...args) => {
      if (sql.includes('INSERT INTO idempotency_records')) {
        saved.push(args);
      }

      return { changes: 1, lastInsertRowid: 1 };
    },
  });
  const db = {
    prepare: statementFor,
    transaction: (fn) =>
      Object.assign((...args) => fn(...args), { immediate: (...args) => fn(...args) }),
  };

  return { db, saved };
}

function createService(db) {
  const logger = createLogger({ level: 'silent' });

  return createTaskService({ taskRepository: createTaskRepository({ db, logger }), logger });
}

describe('idempotency fingerprint', () => {
  test.each(GOLDEN.map((entry) => [entry.body.title, entry]))(
    'validated payload "%s" serializes to the pinned JSON',
    (_title, entry) => {
      expect(JSON.stringify(validateCreateTask(entry.body))).toBe(entry.json);
    },
  );

  test.each(GOLDEN.map((entry) => [entry.body.title, entry]))(
    'payload "%s" is stored with the pinned SHA-256',
    (_title, entry) => {
      const { db, saved } = createRecordingDb();

      createService(db).createTask(entry.body, { idempotencyKey: 'key-0001', userId: 'u1' });

      expect(saved).toHaveLength(1);
      expect(saved[0][2]).toBe(entry.hash);
    },
  );

  test('does not depend on the order of properties or on surrounding whitespace in the request', () => {
    const [{ hash }] = GOLDEN;
    const variants = [
      { title: 'T' },
      { title: '  T  ' },
      { deadline: null, status: 'todo', description: '', title: 'T' },
      { description: '   ', title: 'T', status: undefined },
    ];

    for (const body of variants) {
      const { db, saved } = createRecordingDb();

      createService(db).createTask(body, { idempotencyKey: 'key-0001' });

      expect(saved[0][2]).toBe(hash);
    }
  });

  test('changes when any stored field changes', () => {
    const hashes = new Set();
    const bodies = [
      { title: 'T' },
      { title: 'U' },
      { title: 'T', description: 'x' },
      { title: 'T', status: 'done' },
      { title: 'T', deadline: '2026-12-31' },
    ];

    for (const body of bodies) {
      const { db, saved } = createRecordingDb();

      createService(db).createTask(body, { idempotencyKey: 'key-0001' });
      hashes.add(saved[0][2]);
    }

    expect(hashes.size).toBe(bodies.length);
  });
});
