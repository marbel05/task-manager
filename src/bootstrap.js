import { resolveVersion } from './config/version.js';
import { createDatabase, createPostgresDatabase, verifyDatabase } from './config/database.js';
import { runMigrations } from './config/migrate.js';
import { createApplication } from './container.js';
import { createSystemContext, runWithContext } from './context/request-context.js';
import { listen } from './lifecycle/listen.js';

export async function startServer({ port = 3000, databasePath, logger }) {
  return runWithContext(createSystemContext('startup'), async () => {
    let db;
    try {
      logger.info('Startup started', { port });
      if (process.env.DATABASE_URL) {
        db = await createPostgresDatabase();
        await runMigrations(db);
      } else {
        db = createDatabase(databasePath);
      }
      await verifyDatabase(db);
      logger.info('Database initialized', { check: 'SELECT 1' });
      const app = createApplication({
        db,
        logger,
        version: resolveVersion(),
        healthCheck: () => verifyDatabase(db),
      });
      const server = await listen(app, port);
      logger.info('Task Manager API started', { port: server.address().port });
      return { server, db, app };
    } catch (error) {
      logger.error('Startup failed', { error });
      if (db) {
        if (typeof db.end === 'function') {
          await db.end();
        } else if (db.open) {
          db.close();
        }
      }
      throw error;
    }
  });
}
