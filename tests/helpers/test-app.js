import { createDatabase } from '../../src/config/database.js';
import { createApplication } from '../../src/container.js';
import { createLogger } from '../../src/logging/logger.js';

/**
 * Builds an isolated application: private in-memory database and a logger that
 * collects records instead of printing them.
 * `lines` holds the raw output lines, `logs` the parsed records.
 */
export function createTestContext({
  level = 'debug',
  db = createDatabase(':memory:'),
  healthCheck,
  version,
} = {}) {
  const logs = [];
  const lines = [];
  const logger = createLogger({
    level,
    write: (line) => {
      lines.push(line);
      logs.push(JSON.parse(line));
    },
  });
  const app = createApplication({ db, logger, healthCheck, version });

  return {
    app,
    db,
    logger,
    logs,
    lines,
    clearLogs() {
      logs.length = 0;
      lines.length = 0;
    },
    close() {
      if (db.open) {
        db.close();
      }
    },
  };
}

/** Lets `res.on('finish')` handlers run before the logs are inspected. */
export function flushLogs() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}
