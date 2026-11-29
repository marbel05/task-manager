import { randomUUID } from 'node:crypto';
import { DEFAULT_USER_ID, runWithContext } from '../context/request-context.js';

const ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

function validId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value) ? value : undefined;
}

/**
 * Creates the context of an HTTP request:
 * - requestId: a valid `X-Request-Id` header or a generated UUID;
 * - businessProcessId: a valid `X-Business-Process-Id` header (lets a caller correlate several
 *   requests of one business process) or, by default, the requestId;
 * - userId: the initiator of the operation (`system` until authentication exists).
 */
export function createRequestContextMiddleware({
  generateId = randomUUID,
  // Integration point: upstream trusted middleware may set req.authenticatedUser.
  // HTTP headers are deliberately never treated as authentication evidence.
  resolveUserId = (req) => req.authenticatedUser?.id ?? DEFAULT_USER_ID,
} = {}) {
  return function requestContext(req, res, next) {
    const requestId = validId(req.get('X-Request-Id')) ?? generateId();
    const businessProcessId = validId(req.get('X-Business-Process-Id')) ?? requestId;

    const resolvedUserId = resolveUserId(req);
    const userId =
      typeof resolvedUserId === 'string' && resolvedUserId.trim()
        ? resolvedUserId.trim()
        : DEFAULT_USER_ID;
    const context = { requestId, businessProcessId, userId };

    // Stream-based middleware (the JSON body parser) resumes outside the original
    // async context, so the context is also kept on the request and restored later.
    req.context = context;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Business-Process-Id', businessProcessId);

    runWithContext(context, next);
  };
}

export function restoreContext(req, res, next) {
  runWithContext(req.context ?? {}, next);
}
