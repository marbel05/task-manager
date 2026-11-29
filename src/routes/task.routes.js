import { Router } from 'express';

export function createTaskRouter(taskController) {
  const router = Router();

  router.get('/', taskController.getTasks);
  router.get('/:id', taskController.getTask);
  router.post('/', taskController.createTask);
  router.patch('/:id', taskController.updateTask);
  router.delete('/:id', taskController.deleteTask);

  return router;
}
