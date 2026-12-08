import { createTaskRepository as createRepositoryPort } from '../../packages/task-repository/src/index.js';
import { createPostgresTaskRepository } from './postgres-task.repository.js';
import { createSqliteTaskRepository } from './sqlite-task.adapter.js';

/**
 * Backward-compatible repository factory. New application wiring selects the
 * concrete adapter in the composition root and injects it into the library.
 */
export function createTaskRepository({ db, logger, retry = {} }) {
  const adapter =
    typeof db.query === 'function'
      ? createPostgresTaskRepository({ db, logger })
      : createSqliteTaskRepository({ db, logger, retry });
  return createRepositoryPort({ adapter, logger });
}
