import express from 'express';
import { fileURLToPath } from 'node:url';
import { createApp } from '../app.js';
import { createTaskController } from '../controllers/task.controller.js';
import { createLogger } from '../logging/logger.js';
import { createTaskService } from '../services/task.service.js';
import { createInMemoryTaskRepository } from './in-memory-task-repository.js';

/**
 * Standalone HTTP API running on static in-memory data.
 * It reuses the application layers (routes, controllers, services, validation, error
 * handling) but is wired to an in-memory repository: no database module is imported.
 */
export function createStaticApp({
  logger = createLogger({ level: 'silent' }),
  initialTasks,
  now,
} = {}) {
  const taskRepository = createInMemoryTaskRepository({ initialTasks, now });
  const taskService = createTaskService({ taskRepository, logger });
  const taskController = createTaskController({ taskService, logger });

  const api = createApp({
    logger,
    taskController,
    healthDetails: { mode: 'static-prototype' },
  });

  // Minimal browser UI (one HTML file) in front of the same API; unknown paths fall through to it.
  const app = express();
  app.use(express.static(fileURLToPath(new URL('./ui', import.meta.url)), { maxAge: '1h' }));
  app.use(api);

  return app;
}
