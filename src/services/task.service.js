import { NotFoundError } from '../errors/app-errors.js';
import {
  validateCreateTask,
  validatePagination,
  validateStatusFilter,
  validateUpdateTask,
} from '../validation/task.validation.js';

const mapResult = (value, mapper) =>
  value && typeof value.then === 'function' ? value.then(mapper) : mapper(value);

/** Supports synchronous local SQLite and asynchronous PostgreSQL without changing callers. */
export function createTaskService({ taskRepository, logger }) {
  const log = logger.child({ layer: 'service' });

  return {
    getTasks(status, query = {}) {
      const statusFilter = validateStatusFilter(status);
      const page = validatePagination(query);
      const hasPagination = query.limit !== undefined || query.offset !== undefined;

      log.debug('Listing tasks', {
        operation: 'getTasks',
        statusFilter,
        ...page,
      });

      const result = hasPagination
        ? taskRepository.findAll(statusFilter, page)
        : taskRepository.findAll(statusFilter);

      return mapResult(result, (tasks) => {
        log.info('Tasks listed', {
          operation: 'getTasks',
          rows: tasks.length,
        });
        return tasks;
      });
    },

    getTask(id) {
      log.debug('Fetching task', { operation: 'getTask', taskId: id });

      return mapResult(taskRepository.findById(id), (task) => {
        if (!task) {
          throw new NotFoundError('Task not found');
        }

        log.info('Task fetched', { operation: 'getTask', taskId: id });
        return task;
      });
    },

    createTask(data, { idempotencyKey, userId = 'system' } = {}) {
      log.debug('Creating task', {
        operation: 'createTask',
        idempotent: Boolean(idempotencyKey),
      });

      return mapResult(
        taskRepository.create(validateCreateTask(data), { idempotencyKey, userId }),
        (created) => {
          const result = created?.task ? created : { task: created, replayed: false };

          log.info('Task created', {
            operation: 'createTask',
            taskId: result.task.id,
            replayed: result.replayed,
          });

          return result;
        },
      );
    },

    updateTask(id, data) {
      log.debug('Updating task', { operation: 'updateTask', taskId: id });

      return mapResult(taskRepository.update(id, validateUpdateTask(data)), (task) => {
        if (!task) {
          throw new NotFoundError('Task not found');
        }

        log.info('Task updated', { operation: 'updateTask', taskId: id });
        return task;
      });
    },

    deleteTask(id) {
      log.debug('Deleting task', { operation: 'deleteTask', taskId: id });

      return mapResult(taskRepository.remove(id), (removed) => {
        if (!removed) {
          throw new NotFoundError('Task not found');
        }

        log.info('Task deleted', { operation: 'deleteTask', taskId: id });
      });
    },
  };
}
