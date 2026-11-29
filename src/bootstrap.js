import { createDatabase, verifyDatabase } from './config/database.js';
import { createApplication } from './container.js';
import { createSystemContext, runWithContext } from './context/request-context.js';
import { listen } from './lifecycle/listen.js';

/**
 * Starts the application in a controlled order:
 * 1. open the database and create the schema;
 * 2. check that the database answers queries (`SELECT 1`);
 * 3. build the application;
 * 4. only then start accepting HTTP requests.
 *
 * If any step fails, the database is closed, the error is logged and re-thrown,
 * so the application never runs in a half-initialized state.
 */
export function startServer({ port = 3000, databasePath, databaseOptions, logger }) {
  return runWithContext(createSystemContext('startup'), async () => {
    let db;

    try {
      logger.info('Startup started', { port });

      db = createDatabase(databasePath, databaseOptions);
      verifyDatabase(db);
      logger.info('Database initialized', { check: 'SELECT 1' });

      const app = createApplication({ db, logger });
      const server = await listen(app, port);

      logger.info('Task Manager API started', { port: server.address().port });

      return { server, db, app };
    } catch (error) {
      logger.error('Startup failed', { error });

      if (db?.open) {
        db.close();
      }

      throw error;
    }
  });
}
