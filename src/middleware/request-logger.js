import { runWithContext } from '../context/request-context.js';

function elapsedMs(startedAt) {
  return Math.round((performance.now() - startedAt) * 1000) / 1000;
}

export function createRequestLogger(logger) {
  const log = logger.child({ layer: 'http' });

  return function requestLogger(req, res, next) {
    const startedAt = performance.now();
    const details = { method: req.method, path: req.path };

    log.info('Request started', details);

    res.on('finish', () => {
      runWithContext(req.context ?? {}, () => {
        log.info('Request completed', {
          ...details,
          status: res.statusCode,
          durationMs: elapsedMs(startedAt),
        });
      });
    });

    res.on('close', () => {
      if (!res.writableFinished) {
        runWithContext(req.context ?? {}, () => {
          log.warn('Request aborted', { ...details, durationMs: elapsedMs(startedAt) });
        });
      }
    });

    next();
  };
}
