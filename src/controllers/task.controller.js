import { validateTaskId } from '../validation/task.validation.js';
import { ValidationError } from '../errors/app-errors.js';

export function createTaskController({ taskService, logger }) {
  const log = logger.child({ layer: 'controller' });

  return {
    getTasks(req, res) {
      log.debug('Handling request', {
        operation: 'getTasks',
        hasStatusFilter: req.query.status !== undefined,
      });

      const tasks = taskService.getTasks(req.query.status);

      log.info('Request handled', { operation: 'getTasks', status: 200, rows: tasks.length });
      res.status(200).json(tasks);
    },

    getTask(req, res) {
      const id = validateTaskId(req.params.id);

      log.debug('Handling request', { operation: 'getTask', taskId: id });

      const task = taskService.getTask(id);

      log.info('Request handled', { operation: 'getTask', status: 200, taskId: id });
      res.status(200).json(task);
    },

    createTask(req, res) {
      log.debug('Handling request', { operation: 'createTask' });

      const idempotencyKey = req.get('Idempotency-Key');
      if (idempotencyKey !== undefined && !/^[\x21-\x7E]{1,128}$/.test(idempotencyKey)) {
        throw new ValidationError('Invalid Idempotency-Key');
      }
      const result = taskService.createTask(req.body, {
        idempotencyKey,
        userId: req.context?.userId ?? 'system',
      });
      const status = result.replayed ? 200 : 201;
      log.info('Request handled', {
        operation: 'createTask',
        status,
        taskId: result.task.id,
        replayed: result.replayed,
      });
      res.status(status).json(result.task);
    },

    updateTask(req, res) {
      const id = validateTaskId(req.params.id);

      log.debug('Handling request', { operation: 'updateTask', taskId: id });

      const task = taskService.updateTask(id, req.body);

      log.info('Request handled', { operation: 'updateTask', status: 200, taskId: id });
      res.status(200).json(task);
    },

    deleteTask(req, res) {
      const id = validateTaskId(req.params.id);

      log.debug('Handling request', { operation: 'deleteTask', taskId: id });

      taskService.deleteTask(id);

      log.info('Request handled', { operation: 'deleteTask', status: 204, taskId: id });
      res.status(204).send();
    },
  };
}
