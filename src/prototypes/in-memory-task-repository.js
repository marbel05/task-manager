import { IdempotencyConflictError } from '../errors/app-errors.js';

import { STATIC_TASKS } from './static-tasks.js';

function toTimestamp(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * In-memory replacement for the SQLite repository. It implements the same
 * interface (findAll, findById, create, update, remove) and never touches a database.
 */
export function createInMemoryTaskRepository({
  initialTasks = STATIC_TASKS,
  now = () => new Date(),
} = {}) {
  const tasks = new Map(initialTasks.map((task) => [task.id, { ...task }]));
  let nextId = Math.max(0, ...tasks.keys()) + 1;
  const idempotency = new Map();

  function copyOf(task) {
    return task ? { ...task } : undefined;
  }

  return {
    findAll(status, { limit = 50, offset = 0 } = {}) {
      return [...tasks.values()]
        .filter((task) => !status || task.status === status)
        .sort((left, right) => right.id - left.id)
        .slice(offset, offset + limit)
        .map(copyOf);
    },

    findById(id) {
      return copyOf(tasks.get(id));
    },

    create(
      { title, description = '', status = 'todo', deadline = null },
      { idempotencyKey, userId = 'system' } = {},
    ) {
      const scopeKey = idempotencyKey ? `${userId}:${idempotencyKey}` : null;
      const payload = JSON.stringify({ title, description, status, deadline });

      if (scopeKey && idempotency.has(scopeKey)) {
        const previous = idempotency.get(scopeKey);

        if (previous.payload !== payload) {
          throw new IdempotencyConflictError();
        }

        return { task: copyOf(previous.task), replayed: true };
      }

      const timestamp = toTimestamp(now());

      const task = {
        id: nextId,
        title,
        description,
        status,
        deadline,
        created_at: timestamp,
        updated_at: timestamp,
      };

      nextId += 1;
      tasks.set(task.id, task);

      if (scopeKey) {
        idempotency.set(scopeKey, { payload, task: copyOf(task) });
      }

      return { task: copyOf(task), replayed: false };
    },

    update(id, fields) {
      const current = tasks.get(id);

      if (!current) {
        return null;
      }

      const updated = {
        ...current,
        title: fields.title ?? current.title,
        description: fields.description ?? current.description,
        status: fields.status ?? current.status,
        deadline: fields.deadline === undefined ? current.deadline : fields.deadline,
        updated_at: toTimestamp(now()),
      };

      tasks.set(id, updated);

      return copyOf(updated);
    },

    remove(id) {
      return tasks.delete(id);
    },
  };
}
