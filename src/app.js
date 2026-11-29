import express from 'express';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createRequestContextMiddleware, restoreContext } from './middleware/request-context.js';
import { createRequestLogger } from './middleware/request-logger.js';
import { createTaskRouter } from './routes/task.routes.js';

export function createApp({
  logger,
  taskController,
  requestContext = createRequestContextMiddleware(),
  healthDetails = {},
}) {
  const app = express();

  app.use(requestContext);
  app.use(createRequestLogger(logger));
  app.use(express.json());
  app.use(restoreContext);

  app.get('/health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      application: 'Task Manager',
      ...healthDetails,
    });
  });

  app.use('/api/tasks', createTaskRouter(taskController));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
