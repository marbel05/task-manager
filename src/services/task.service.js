import { NotFoundError } from '../errors/app-errors.js';
import {
  validateCreateTask,
  validateStatusFilter,
  validateUpdateTask,
} from '../validation/task.validation.js';

export function createTaskService({ taskRepository, logger }) {
  const log = logger.child({ layer: 'service' });

  return {
    getTasks(status) {
      // Validate first: only a known status value may be logged, never arbitrary input.
      const statusFilter = validateStatusFilter(status);

      log.debug('Listing tasks', { operation: 'getTasks', statusFilter });

      const tasks = taskRepository.findAll(statusFilter);

      log.info('Tasks listed', { operation: 'getTasks', rows: tasks.length });

      return tasks;
    },

    getTask(id) {
      log.debug('Fetching task', { operation: 'getTask', taskId: id });

      const task = taskRepository.findById(id);

      if (!task) {
        throw new NotFoundError('Task not found');
      }

      log.info('Task fetched', { operation: 'getTask', taskId: id });

      return task;
    },

    createTask(data, { idempotencyKey, userId = 'system' } = {}) {
      log.debug('Creating task', { operation: 'createTask', idempotent: Boolean(idempotencyKey) });

      const created = taskRepository.create(validateCreateTask(data), { idempotencyKey, userId });
      // The static prototype and the persistent repository share this service contract.
      const result = created?.task ? created : { task: created, replayed: false };

      log.info('Task created', {
        operation: 'createTask',
        taskId: result.task.id,
        replayed: result.replayed,
      });

      return result;
    },

    updateTask(id, data) {
      log.debug('Updating task', { operation: 'updateTask', taskId: id });

      const task = taskRepository.update(id, validateUpdateTask(data));

      if (!task) {
        throw new NotFoundError('Task not found');
      }

      log.info('Task updated', { operation: 'updateTask', taskId: id });

      return task;
    },

    deleteTask(id) {
      log.debug('Deleting task', { operation: 'deleteTask', taskId: id });

      if (!taskRepository.remove(id)) {
        throw new NotFoundError('Task not found');
      }

      log.info('Task deleted', { operation: 'deleteTask', taskId: id });
    },
  };
}
