import { createApp } from './app.js';
import { createTaskController } from './controllers/task.controller.js';
import { createTaskRepository } from '../packages/task-repository/src/index.js';
import { createPostgresTaskRepository } from './repositories/postgres-task.repository.js';
import { createSqliteTaskRepository } from './repositories/sqlite-task.adapter.js';
import { createTaskService } from './services/task.service.js';

/**
 * Composition root: the only place that wires concrete implementations together.
 * Wiring: db -> repository -> service -> controller -> app.
 */
export function createContainer({ db, logger }) {
  const adapter =
    typeof db.query === 'function'
      ? createPostgresTaskRepository({ db })
      : createSqliteTaskRepository({ db, logger });
  const taskRepository = createTaskRepository({ adapter, logger });
  const taskService = createTaskService({ taskRepository, logger });
  const taskController = createTaskController({ taskService, logger });

  return { taskRepository, taskService, taskController };
}

export function createApplication({ db, logger, ...appOptions }) {
  const { taskController } = createContainer({ db, logger });

  return createApp({ logger, taskController, ...appOptions });
}
