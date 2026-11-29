import { describe, expect, test } from '@jest/globals';
import { createSystemContext, runWithContext } from '../../src/context/request-context.js';
import { createLogger } from '../../src/logging/logger.js';

function createCapture(options = {}) {
  const lines = [];
  const logger = createLogger({
    write: (line) => lines.push(line),
    now: () => new Date('2026-11-23T10:00:00.000Z'),
    ...options,
  });

  return { logger, lines, records: () => lines.map((line) => JSON.parse(line)) };
}

describe('Logger', () => {
  test('writes one structured JSON line per record', () => {
    const { logger, lines, records } = createCapture();

    logger.info('Hello', { operation: 'test' });

    expect(lines).toHaveLength(1);
    expect(lines[0].endsWith('\n')).toBe(true);
    expect(records()[0]).toEqual({
      time: '2026-11-23T10:00:00.000Z',
      level: 'info',
      message: 'Hello',
      businessProcessId: null,
      requestId: null,
      userId: null,
      operation: 'test',
    });
  });

  test('adds the request context automatically', () => {
    const { logger, records } = createCapture();

    runWithContext({ businessProcessId: 'process-1', userId: 'system' }, () => {
      logger.warn('Inside context');
    });

    expect(records()[0]).toMatchObject({ businessProcessId: 'process-1', userId: 'system' });
  });

  test('does not let fields override the context or reserved keys', () => {
    const { logger, records } = createCapture();

    runWithContext({ businessProcessId: 'real', userId: 'system' }, () => {
      logger.info('Real message', { businessProcessId: 'fake', level: 'debug', message: 'fake' });
    });

    expect(records()[0]).toMatchObject({
      businessProcessId: 'real',
      level: 'info',
      message: 'Real message',
    });
  });

  test('filters records below the configured level', () => {
    const { logger, records } = createCapture({ level: 'warn' });

    logger.debug('hidden');
    logger.info('hidden');
    logger.warn('shown');
    logger.error('shown');

    expect(records().map((record) => record.level)).toEqual(['warn', 'error']);
  });

  test('supports the silent level', () => {
    const { logger, lines } = createCapture({ level: 'silent' });

    logger.error('hidden');

    expect(lines).toHaveLength(0);
  });

  test('falls back to info for an unknown level', () => {
    const { logger, records } = createCapture({ level: 'verbose' });

    logger.debug('hidden');
    logger.info('shown');

    expect(records().map((record) => record.message)).toEqual(['shown']);
  });

  test('child loggers add bindings and share the output', () => {
    const { logger, records } = createCapture();

    logger.child({ layer: 'service' }).info('From child');

    expect(records()[0]).toMatchObject({ layer: 'service', message: 'From child' });
  });

  test('redacts sensitive and user-provided content', () => {
    const { logger, records } = createCapture();

    logger.info('Sensitive', {
      title: 'Private task',
      description: 'Private text',
      password: 'p',
      nested: { apiKey: 'k', Authorization: 'Bearer x', safe: 1 },
    });

    expect(records()[0]).toMatchObject({
      title: '[redacted]',
      description: '[redacted]',
      password: '[redacted]',
      nested: { apiKey: '[redacted]', Authorization: '[redacted]', safe: 1 },
    });
  });

  test('serializes errors with their cause', () => {
    const { logger, records } = createCapture();
    const cause = Object.assign(new Error('disk full'), { code: 'SQLITE_FULL' });

    logger.error('Failed', { error: new Error('outer', { cause }) });

    const { error } = records()[0];

    expect(error.name).toBe('Error');
    expect(error.message).toBe('outer');
    expect(error.stack).toContain('outer');
    expect(error.cause).toMatchObject({ message: 'disk full', code: 'SQLITE_FULL' });
  });

  test('never throws when the output fails or a value cannot be serialized', () => {
    const failing = createLogger({
      write: () => {
        throw new Error('stream closed');
      },
    });
    const { logger } = createCapture();
    const circular = {};
    circular.self = circular;

    expect(() => failing.info('x')).not.toThrow();
    expect(() => logger.info('x', { circular })).not.toThrow();
  });
  test('adds requestId, businessProcessId and userId from the context', () => {
    const { logger, records } = createCapture();

    runWithContext({ requestId: 'req-1', businessProcessId: 'process-1', userId: 'system' }, () => {
      logger.info('With ids');
    });

    expect(records()[0]).toMatchObject({
      requestId: 'req-1',
      businessProcessId: 'process-1',
      userId: 'system',
    });
  });

  test('system contexts have a businessProcessId and the default user', () => {
    const context = createSystemContext('startup', () => 'fixed-id');

    expect(context).toEqual({
      requestId: null,
      businessProcessId: 'startup-fixed-id',
      userId: 'system',
    });
  });

  describe('context propagation through asynchronous operations', () => {
    const context = { requestId: 'r', businessProcessId: 'async-process', userId: 'system' };

    test('keeps the context after await, timers, nextTick, setImmediate and promise chains', async () => {
      const { logger, records } = createCapture();

      await runWithContext(context, async () => {
        logger.info('start');
        await Promise.resolve();
        logger.info('after microtask');
        await new Promise((resolve) => setTimeout(resolve, 5));
        logger.info('after timer');
        await new Promise((resolve) => setImmediate(resolve));
        logger.info('after immediate');
        await new Promise((resolve) => process.nextTick(resolve));
        logger.info('after nextTick');
        await Promise.all(
          [1, 2, 3].map(async () => Promise.resolve().then(() => logger.info('in all'))),
        );
      });

      expect(records()).toHaveLength(8);
      expect(records().every((record) => record.businessProcessId === 'async-process')).toBe(true);
    });

    test('keeps contexts of concurrent asynchronous flows separate', async () => {
      const { logger, records } = createCapture();

      await Promise.all(
        ['a', 'b', 'c', 'd', 'e'].map((name, index) =>
          runWithContext({ businessProcessId: `flow-${name}` }, async () => {
            await new Promise((resolve) => setTimeout(resolve, (5 - index) * 3));
            logger.info('step', { flow: name });
            await Promise.resolve();
            logger.info('done', { flow: name });
          }),
        ),
      );

      expect(records()).toHaveLength(10);
      records().forEach((record) => {
        expect(record.businessProcessId).toBe(`flow-${record.flow}`);
      });
    });

    test('does not leak the context outside runWithContext', async () => {
      const { logger, records } = createCapture();

      await runWithContext(context, async () => {
        await Promise.resolve();
      });
      logger.info('outside');

      expect(records()[0].businessProcessId).toBeNull();
    });
  });
});
