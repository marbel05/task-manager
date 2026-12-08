const REQUIRED_METHODS = ['findAll', 'findById', 'create', 'update', 'remove'];

function elapsedMs(startedAt) {
  return Math.round((performance.now() - startedAt) * 1000) / 1000;
}

function describeResult(operation, result) {
  switch (operation) {
    case 'findAll':
      return { rows: result.length };
    case 'findById':
      return { found: Boolean(result) };
    case 'create': {
      const task = result?.task ?? result;
      return { taskId: task?.id, replayed: Boolean(result?.replayed) };
    }
    case 'update':
      return { found: Boolean(result) };
    case 'remove':
      return { deleted: result };
    default:
      return {};
  }
}

function operationDetails(operation, args) {
  switch (operation) {
    case 'findAll':
      return { statusFilter: args[0] };
    case 'findById':
      return { taskId: args[0] };
    case 'create':
      return { idempotent: Boolean(args[1]?.idempotencyKey) };
    case 'update':
      return { taskId: args[0], fields: Object.keys(args[1] ?? {}) };
    case 'remove':
      return { taskId: args[0] };
    default:
      return {};
  }
}

/**
 * Creates the database-agnostic repository boundary from injected ports.
 * It owns the stable operation contract and cross-adapter timing/logging, while
 * SQL, transactions, connection management and retry policy stay in adapters.
 */
export function createTaskRepository({ adapter, logger } = {}) {
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError('A task repository adapter must be injected');
  }
  if (!logger || typeof logger.child !== 'function') {
    throw new TypeError('A repository logger must be injected');
  }

  for (const method of REQUIRED_METHODS) {
    if (typeof adapter[method] !== 'function') {
      throw new TypeError(`Task repository adapter must implement ${method}()`);
    }
  }

  const log = logger.child({ layer: 'repository' });
  const invoke = (operation, args) => {
    const details = operationDetails(operation, args);
    const startedAt = performance.now();
    log.debug('Database operation started', { operation, ...details });

    const complete = (result) => {
      log.info('Database operation completed', {
        operation,
        ...details,
        ...describeResult(operation, result),
        durationMs: elapsedMs(startedAt),
      });
      return result;
    };
    const fail = (error) => {
      log.error('Database operation failed', {
        operation,
        ...details,
        durationMs: elapsedMs(startedAt),
        attempts: error?.attempts,
        error: error?.cause ?? error,
      });
      throw error;
    };

    try {
      const result = adapter[operation](...args);
      return result && typeof result.then === 'function'
        ? result.then(complete, fail)
        : complete(result);
    } catch (error) {
      return fail(error);
    }
  };

  return Object.freeze(
    Object.fromEntries(
      REQUIRED_METHODS.map((method) => [method, (...args) => invoke(method, args)]),
    ),
  );
}
