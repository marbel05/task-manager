import { createHash } from 'node:crypto';
import {
  DatabaseBusyError,
  DatabaseError,
  IdempotencyConflictError,
} from '../errors/app-errors.js';

function isBusyError(error) {
  return (
    typeof error?.code === 'string' &&
    (error.code.startsWith('SQLITE_BUSY') || error.code.startsWith('SQLITE_LOCKED'))
  );
}

function syncDelay(ms) {
  if (ms > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  }
}

export function createSqliteTaskRepository({ db, logger, retry = {} }) {
  const log = logger.child({ layer: 'repository' });
  const maxAttempts = Math.max(1, Math.min(5, retry.maxAttempts ?? 3));
  const baseDelayMs = Math.max(0, Math.min(250, retry.baseDelayMs ?? 20));
  const delay = retry.sleep ?? syncDelay;

  const statements = {
    findAll: db.prepare('SELECT * FROM tasks ORDER BY id DESC LIMIT ? OFFSET ?'),
    findByStatus: db.prepare(
      'SELECT * FROM tasks WHERE status = ? ORDER BY id DESC LIMIT ? OFFSET ?',
    ),
    findById: db.prepare('SELECT * FROM tasks WHERE id = ?'),
    insert: db.prepare(
      'INSERT INTO tasks (title, description, status, deadline) VALUES (?, ?, ?, ?)',
    ),
    update: db.prepare(
      'UPDATE tasks SET title = ?, description = ?, status = ?, deadline = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    ),
    remove: db.prepare('DELETE FROM tasks WHERE id = ?'),
    findIdempotency: db.prepare(
      'SELECT request_hash, response_json FROM idempotency_records WHERE user_id = ? AND idempotency_key = ?',
    ),
    saveIdempotency: db.prepare(
      'INSERT INTO idempotency_records (user_id, idempotency_key, request_hash, response_json, task_id) VALUES (?, ?, ?, ?, ?)',
    ),
  };

  const createTransaction = db.transaction(({ task, idempotencyKey, userId, requestHash }) => {
    if (idempotencyKey) {
      const previous = statements.findIdempotency.get(userId, idempotencyKey);

      if (previous) {
        if (previous.request_hash !== requestHash) {
          throw new IdempotencyConflictError();
        }

        return { task: JSON.parse(previous.response_json), replayed: true };
      }
    }

    const inserted = statements.insert.run(
      task.title,
      task.description,
      task.status,
      task.deadline,
    );

    const created = statements.findById.get(Number(inserted.lastInsertRowid));

    if (idempotencyKey) {
      statements.saveIdempotency.run(
        userId,
        idempotencyKey,
        requestHash,
        JSON.stringify(created),
        created.id,
      );
    }

    return { task: created, replayed: false };
  });

  const updateTransaction = db.transaction((id, fields) => {
    const current = statements.findById.get(id);

    if (!current) {
      return null;
    }

    const updated = {
      title: fields.title ?? current.title,
      description: fields.description ?? current.description,
      status: fields.status ?? current.status,
      deadline: fields.deadline === undefined ? current.deadline : fields.deadline,
    };

    statements.update.run(updated.title, updated.description, updated.status, updated.deadline, id);

    return statements.findById.get(id);
  });

  function execute(operation, work, { retryable = false } = {}) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return work();
      } catch (error) {
        if (isBusyError(error) && retryable && attempt < maxAttempts) {
          log.warn('Database operation retrying', { operation, attempt, maxAttempts });
          delay(baseDelayMs * attempt);
          continue;
        }

        const failure = isBusyError(error)
          ? new DatabaseBusyError({ cause: error })
          : error instanceof IdempotencyConflictError
            ? error
            : new DatabaseError('Database error', { cause: error });

        failure.attempts = attempt;
        throw failure;
      }
    }
  }

  return {
    findAll(status, { limit = 50, offset = 0 } = {}) {
      return execute(
        'findAll',
        () =>
          status
            ? statements.findByStatus.all(status, limit, offset)
            : statements.findAll.all(limit, offset),
        { retryable: true },
      );
    },

    findById(id) {
      return execute('findById', () => statements.findById.get(id), {
        retryable: true,
      });
    },

    create(task, { idempotencyKey, userId = 'system' } = {}) {
      const requestHash = idempotencyKey
        ? createHash('sha256').update(JSON.stringify(task)).digest('hex')
        : null;

      const result = execute(
        'create',
        () => createTransaction.immediate({ task, idempotencyKey, userId, requestHash }),
        { retryable: Boolean(idempotencyKey) },
      );

      return idempotencyKey ? result : result.task;
    },

    update(id, fields) {
      return execute('update', () => updateTransaction.immediate(id, fields));
    },

    remove(id) {
      return execute('remove', () => statements.remove.run(id).changes > 0);
    },
  };
}
