import { createSystemContext, runWithContext } from '../context/request-context.js';

export function createShutdownHandler({
  server,
  db = null,
  logger,
  exit = (code) => process.exit(code),
  timeoutMs = 10_000,
}) {
  let shuttingDown = false;

  function closeDatabase() {
    if (typeof db?.end === 'function') {
      return db.end();
    }
    if (db?.open) {
      db.close();
    }
  }

  async function runShutdown(signal) {
    logger.info('Shutdown started', { signal });

    const forceExit = setTimeout(() => {
      logger.error('Shutdown timed out', { timeoutMs });
      exit(1);
    }, timeoutMs);
    forceExit.unref();

    try {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections?.();
      });

      await closeDatabase();
      clearTimeout(forceExit);
      logger.info('Shutdown completed', { signal });
      exit(0);
    } catch (error) {
      clearTimeout(forceExit);
      logger.error('Shutdown failed', { signal, error });

      try {
        await closeDatabase();
      } catch (closeError) {
        logger.error('Database close failed', { error: closeError });
      }

      exit(1);
    }
  }

  return function shutdown(signal) {
    if (shuttingDown) {
      return Promise.resolve();
    }

    shuttingDown = true;

    return runWithContext(createSystemContext('shutdown'), () => runShutdown(signal));
  };
}
