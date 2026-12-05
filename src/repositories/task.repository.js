import { createPostgresTaskRepository } from './postgres-task.repository.js';
import { createHash } from 'node:crypto';
import {
  DatabaseBusyError,
  DatabaseError,
  IdempotencyConflictError,
} from '../errors/app-errors.js';

function elapsedMs(startedAt) {
  return Math.round((performance.now() - startedAt) * 1000) / 1000;
}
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

export function createTaskRepository({ db, logger, retry = {} }) {
  if (typeof db.query === 'function') {
    return createPostgresTaskRepository({ db, logger });
  }
  const log = logger.child({ layer: 'repository' });
  const maxAttempts = Math.max(1, Math.min(5, retry.maxAttempts ?? 3));
  const baseDelayMs = Math.max(0, Math.min(250, retry.baseDelayMs ?? 20));
  const delay = retry.sleep ?? syncDelay;
  const statements = {
    findAll: db.prepare('SELECT * FROM tasks ORDER BY id DESC'),
    findByStatus: db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY id DESC'),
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

  function execute(operation, details, work, describeResult, { retryable = false } = {}) {
    const startedAt = performance.now();
    log.debug('Database operation started', { operation, ...details });
    let result;
    for (let attempt = 1; ; attempt += 1) {
      try {
        result = work();
        break;
      } catch (error) {
        if (isBusyError(error) && retryable && attempt < maxAttempts) {
          log.warn('Database operation retrying', { operation, attempt, maxAttempts });
          delay(baseDelayMs * attempt);
          continue;
        }
        log.error('Database operation failed', {
          operation,
          ...details,
          durationMs: elapsedMs(startedAt),
          attempts: attempt,
          error,
        });
        throw isBusyError(error)
          ? new DatabaseBusyError({ cause: error })
          : error instanceof IdempotencyConflictError
            ? error
            : new DatabaseError('Database error', { cause: error });
      }
    }
    log.info('Database operation completed', {
      operation,
      ...details,
      ...describeResult(result),
      durationMs: elapsedMs(startedAt),
    });
    return result;
  }

  return {
    findAll(status) {
      return execute(
        'findAll',
        { statusFilter: status },
        () => (status ? statements.findByStatus.all(status) : statements.findAll.all()),
        (tasks) => ({ rows: tasks.length }),
        { retryable: true },
      );
    },
    findById(id) {
      return execute(
        'findById',
        { taskId: id },
        () => statements.findById.get(id),
        (task) => ({ found: Boolean(task) }),
        { retryable: true },
      );
    },
    create(task, { idempotencyKey, userId = 'system' } = {}) {
      const requestHash = idempotencyKey
        ? createHash('sha256').update(JSON.stringify(task)).digest('hex')
        : null;
      const result = execute(
        'create',
        { idempotent: Boolean(idempotencyKey) },
        () => createTransaction.immediate({ task, idempotencyKey, userId, requestHash }),
        (created) => ({ taskId: created.task.id, replayed: created.replayed }),
        { retryable: Boolean(idempotencyKey) },
      );
      // Preserve the original repository contract for callers that omit the key.
      return idempotencyKey ? result : result.task;
    },
    update(id, fields) {
      return execute(
        'update',
        { taskId: id, fields: Object.keys(fields) },
        () => updateTransaction.immediate(id, fields),
        (task) => ({ found: Boolean(task) }),
      );
    },
    remove(id) {
      return execute(
        'remove',
        { taskId: id },
        () => statements.remove.run(id).changes > 0,
        (deleted) => ({ deleted }),
      );
    },
  };
}
