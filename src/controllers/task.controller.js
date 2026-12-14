import { validateTaskId } from '../validation/task.validation.js';
import { ValidationError } from '../errors/app-errors.js';

const mapResult = (value, mapper) =>
  value && typeof value.then === 'function' ? value.then(mapper) : mapper(value);

export function createTaskController({ taskService, logger }) {
  const log = logger.child({ layer: 'controller' });

  return {
    getTasks(req, res) {
      const hasPagination = req.query.limit !== undefined || req.query.offset !== undefined;

      log.debug('Handling request', {
        operation: 'getTasks',
        hasStatusFilter: req.query.status !== undefined,
        limit: req.query.limit,
        offset: req.query.offset,
      });

      const result = hasPagination
        ? taskService.getTasks(req.query.status, req.query)
        : taskService.getTasks(req.query.status);

      return mapResult(result, (tasks) => {
        log.info('Request handled', {
          operation: 'getTasks',
          status: 200,
          rows: tasks.length,
        });

        res.status(200).json(tasks);
      });
    },

    getTask(req, res) {
      const id = validateTaskId(req.params.id);

      log.debug('Handling request', { operation: 'getTask', taskId: id });

      return mapResult(taskService.getTask(id), (task) => {
        log.info('Request handled', {
          operation: 'getTask',
          status: 200,
          taskId: id,
        });

        res.status(200).json(task);
      });
    },

    createTask(req, res) {
      log.debug('Handling request', { operation: 'createTask' });

      const idempotencyKey = req.get('Idempotency-Key');

      if (idempotencyKey !== undefined && !/^[\x21-\x7E]{1,128}$/.test(idempotencyKey)) {
        throw new ValidationError('Invalid Idempotency-Key');
      }

      return mapResult(
        taskService.createTask(req.body, {
          idempotencyKey,
          userId: req.context?.userId ?? 'system',
        }),
        (result) => {
          const status = result.replayed ? 200 : 201;

          log.info('Request handled', {
            operation: 'createTask',
            status,
            taskId: result.task.id,
            replayed: result.replayed,
          });

          res.status(status).json(result.task);
        },
      );
    },

    updateTask(req, res) {
      const id = validateTaskId(req.params.id);

      log.debug('Handling request', { operation: 'updateTask', taskId: id });

      return mapResult(taskService.updateTask(id, req.body), (task) => {
        log.info('Request handled', {
          operation: 'updateTask',
          status: 200,
          taskId: id,
        });

        res.status(200).json(task);
      });
    },

    deleteTask(req, res) {
      const id = validateTaskId(req.params.id);

      log.debug('Handling request', { operation: 'deleteTask', taskId: id });

      return mapResult(taskService.deleteTask(id), () => {
        log.info('Request handled', {
          operation: 'deleteTask',
          status: 204,
          taskId: id,
        });

        res.status(204).send();
      });
    },
  };
}
