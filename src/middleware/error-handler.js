import { runWithContext } from '../context/request-context.js';
import { AppError } from '../errors/app-errors.js';

export function notFoundHandler(req, res) {
  res.status(404).json({ error: 'Route not found' });
}

function describeError(error) {
  if (error instanceof AppError) {
    return { status: error.status, message: error.message };
  }

  if (error?.type === 'entity.parse.failed') {
    return { status: 400, message: 'Invalid JSON body' };
  }

  if (error?.type === 'entity.too.large') {
    return { status: 413, message: 'Request body is too large' };
  }

  if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) {
    return { status: error.status, message: 'Invalid request' };
  }

  return { status: 500, message: 'Internal server error' };
}

export function createErrorHandler(logger) {
  const log = logger.child({ layer: 'http' });

  return function errorHandler(error, req, res, next) {
    if (res.headersSent) {
      next(error);
      return;
    }

    const { status, message } = describeError(error);

    runWithContext(req.context ?? {}, () => {
      if (status >= 500) {
        log.error('Request failed', { status, error });
      } else {
        // Messages of third-party parser errors may echo a fragment of the request body
        // (for example `Unexpected token 'h', "{"password":hunter2}"`), so only the error
        // type is logged for them. Messages of our own AppError classes are safe.
        log.warn('Request rejected', {
          status,
          error:
            error instanceof AppError
              ? { name: error.name, message: error.message }
              : { name: error?.name, type: error?.type },
        });
      }
    });

    if (status === 503) {
      res.set('Retry-After', '1');
    }

    res.status(status).json({ error: message });
  };
}
