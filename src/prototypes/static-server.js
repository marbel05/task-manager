import { createSystemContext, runWithContext } from '../context/request-context.js';
import { listen } from '../lifecycle/listen.js';
import { createShutdownHandler } from '../lifecycle/shutdown.js';
import { createLogger } from '../logging/logger.js';
import { createStaticApp } from './static-app.js';

const PORT = Number(process.env.PORT) || 3001;

const logger = createLogger({ level: process.env.LOG_LEVEL ?? 'info' });

try {
  const server = await runWithContext(createSystemContext('startup'), async () => {
    const started = await listen(createStaticApp({ logger }), PORT);

    logger.info('Task Manager static prototype started', {
      port: started.address().port,
      database: false,
    });

    return started;
  });

  const shutdown = createShutdownHandler({ server, logger });

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
} catch (error) {
  runWithContext(createSystemContext('startup'), () => {
    logger.error('Static prototype failed to start', { port: PORT, error });
  });
  process.exitCode = 1;
}
