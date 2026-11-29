import { getContext } from '../context/request-context.js';

const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: Number.POSITIVE_INFINITY,
};

const RESERVED_KEYS = new Set([
  'time',
  'level',
  'message',
  'businessProcessId',
  'requestId',
  'userId',
]);
const SENSITIVE_KEY =
  /^(title|description)$|password|token|authorization|cookie|secret|api[-_]?key/i;
const REDACTED = '[redacted]';
const MAX_DEPTH = 4;

// `instanceof` fails for errors created in another realm (for example inside Jest's VM).
function isError(value) {
  return value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';
}

function serializeError(error, depth = 0) {
  const serialized = { name: error.name, message: error.message };

  if (error.code !== undefined) {
    serialized.code = error.code;
  }

  if (error.stack) {
    serialized.stack = error.stack;
  }

  if (isError(error.cause) && depth < 2) {
    serialized.cause = serializeError(error.cause, depth + 1);
  }

  return serialized;
}

function sanitize(value, key, depth) {
  if (key !== undefined && SENSITIVE_KEY.test(key)) {
    return REDACTED;
  }

  if (isError(value)) {
    return serializeError(value);
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (depth >= MAX_DEPTH) {
    return '[truncated]';
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, undefined, depth + 1));
  }

  return Object.fromEntries(
    Object.entries(value).map(([entryKey, entryValue]) => [
      entryKey,
      sanitize(entryValue, entryKey, depth + 1),
    ]),
  );
}

function defaultWrite(line) {
  process.stdout.write(line);
}

export function createLogger({
  write = defaultWrite,
  level = 'info',
  now = () => new Date(),
  bindings = {},
} = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;

  function log(levelName, message, fields = {}) {
    if (LEVELS[levelName] < threshold) {
      return;
    }

    const { businessProcessId = null, requestId = null, userId = null } = getContext();
    const safeFields = Object.fromEntries(
      Object.entries(sanitize({ ...bindings, ...fields }, undefined, 0)).filter(
        ([key]) => !RESERVED_KEYS.has(key),
      ),
    );

    try {
      write(
        `${JSON.stringify({
          time: now().toISOString(),
          level: levelName,
          message,
          businessProcessId,
          requestId,
          userId,
          ...safeFields,
        })}\n`,
      );
    } catch {
      // Logging must never break request processing.
    }
  }

  return {
    debug: (message, fields) => log('debug', message, fields),
    info: (message, fields) => log('info', message, fields),
    warn: (message, fields) => log('warn', message, fields),
    error: (message, fields) => log('error', message, fields),
    child: (extraBindings) =>
      createLogger({ write, level, now, bindings: { ...bindings, ...extraBindings } }),
  };
}
