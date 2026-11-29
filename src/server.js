import { startServer } from './bootstrap.js';
import { createShutdownHandler } from './lifecycle/shutdown.js';
import { createLogger } from './logging/logger.js';

const PORT = Number(process.env.PORT) || 3000;

const logger = createLogger({ level: process.env.LOG_LEVEL ?? 'info' });

try {
  const { server, db } = await startServer({
    port: PORT,
    databasePath: process.env.DATABASE_PATH,
    logger,
  });

  const shutdown = createShutdownHandler({ server, db, logger });

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
} catch {
  // startServer has already logged the reason and released the resources.
  process.exitCode = 1;
}
