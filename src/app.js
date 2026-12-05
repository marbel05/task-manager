import express from 'express';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createRequestContextMiddleware, restoreContext } from './middleware/request-context.js';
import { createRequestLogger } from './middleware/request-logger.js';
import { createTaskRouter } from './routes/task.routes.js';
import { resolveVersion } from './config/version.js';

export function createApp({
  logger,
  taskController,
  requestContext = createRequestContextMiddleware(),
  healthDetails = {},
  version = resolveVersion(),
  healthCheck,
}) {
  const app = express();

  app.use(requestContext);
  app.use(createRequestLogger(logger));
  app.use(express.json());
  app.use(restoreContext);
  app.use((req, res, next) => {
    const originToken = process.env.ORIGIN_AUTH_TOKEN;
    if (
      originToken &&
      req.path !== '/health' &&
      req.path !== '/version' &&
      req.get('X-Origin-Token') !== originToken
    ) {
      res.sendStatus(404);
      return;
    }
    next();
  });

  app.get('/version', (req, res) => res.status(200).json({ version, sha: version }));

  app.get('/health', async (req, res) => {
    try {
      if (healthCheck) {
        await healthCheck();
      }
    } catch {
      res.status(503).json({ status: 'error', application: 'Task Manager' });
      return;
    }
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
