import { describe, expect, jest, test } from '@jest/globals';
import { createLogger } from '../../src/logging/logger.js';
import { createShutdownHandler } from '../../src/lifecycle/shutdown.js';

function setup({ closeError, dbOpen = true } = {}) {
  const calls = [];
  const server = {
    close: jest.fn((callback) => {
      calls.push('server.close');
      callback(closeError);
    }),
    closeIdleConnections: jest.fn(),
  };
  const db = {
    open: dbOpen,
    close: jest.fn(() => calls.push('db.close')),
  };
  const exit = jest.fn((code) => calls.push(`exit:${code}`));
  const logs = [];
  const logger = createLogger({ write: (line) => logs.push(JSON.parse(line)) });
  const shutdown = createShutdownHandler({ server, db, logger, exit });

  return { server, db, exit, logs, calls, shutdown };
}

describe('Graceful shutdown', () => {
  test('stops the server, closes the database and exits with 0', async () => {
    const { shutdown, calls, logs } = setup();

    await shutdown('SIGTERM');

    expect(calls).toEqual(['server.close', 'db.close', 'exit:0']);
    expect(logs.map((entry) => entry.message)).toEqual(['Shutdown started', 'Shutdown completed']);
    expect(logs[0].signal).toBe('SIGTERM');
  });

  test('runs only once when several signals arrive', async () => {
    const { shutdown, db, exit } = setup();

    await Promise.all([shutdown('SIGINT'), shutdown('SIGTERM')]);

    expect(db.close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  test('still closes the database and exits with 1 when the server fails to close', async () => {
    const { shutdown, calls, logs } = setup({ closeError: new Error('close failed') });

    await shutdown('SIGINT');

    expect(calls).toEqual(['server.close', 'db.close', 'exit:1']);
    expect(logs.some((entry) => entry.message === 'Shutdown failed')).toBe(true);
  });

  test('does not close a database that is already closed', async () => {
    const { shutdown, db, exit } = setup({ dbOpen: false });

    await shutdown('SIGTERM');

    expect(db.close).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });

  test('works without a database (static prototype)', async () => {
    const server = { close: (callback) => callback() };
    const exit = jest.fn();
    const shutdown = createShutdownHandler({
      server,
      logger: createLogger({ level: 'silent' }),
      exit,
    });

    await shutdown('SIGTERM');

    expect(exit).toHaveBeenCalledWith(0);
  });
});
