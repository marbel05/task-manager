import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/**
 * Authentication is not implemented yet, so every operation is attributed to this
 * safe default initiator. See ADR 0004.
 */
export const DEFAULT_USER_ID = 'system';

const storage = new AsyncLocalStorage();

export function runWithContext(context, callback) {
  return storage.run(context, callback);
}

export function getContext() {
  return storage.getStore() ?? {};
}

/**
 * Context for work that is not triggered by an HTTP request (startup, shutdown).
 * It still has a businessProcessId, so every log record can be correlated.
 */
export function createSystemContext(name, generateId = randomUUID) {
  return {
    requestId: null,
    businessProcessId: `${name}-${generateId()}`,
    userId: DEFAULT_USER_ID,
  };
}
