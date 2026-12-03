import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { NotFoundError, ValidationError } from '../../src/errors/app-errors.js';
import { createLogger } from '../../src/logging/logger.js';
import { createTaskService } from '../../src/services/task.service.js';

const repository = {
  findAll: jest.fn(),
  findById: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  remove: jest.fn(),
};

let logs;
let service;

beforeEach(() => {
  jest.clearAllMocks();
  logs = [];
  service = createTaskService({
    taskRepository: repository,
    logger: createLogger({ level: 'debug', write: (line) => logs.push(JSON.parse(line)) }),
  });
});

const entry = (level, message) =>
  logs.find((line) => line.level === level && line.message === message);

function expectError(action, ErrorClass, message) {
  let thrown;

  try {
    action();
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(ErrorClass);
  expect(thrown.message).toBe(message);
}

describe('Task service: delegation to the repository', () => {
  test('passes a valid status filter to the repository', () => {
    repository.findAll.mockReturnValue([]);

    service.getTasks('in_progress');

    expect(repository.findAll).toHaveBeenCalledWith('in_progress');
  });

  test('looks a task up by the exact id it was given', () => {
    repository.findById.mockReturnValue({ id: 7 });

    service.getTask(7);

    expect(repository.findById).toHaveBeenCalledWith(7);
  });

  test('forwards the idempotency key and the user id to the repository', () => {
    repository.create.mockReturnValue({ task: { id: 1 }, replayed: false });

    service.createTask({ title: 'T' }, { idempotencyKey: 'key-1', userId: 'user-9' });

    expect(repository.create).toHaveBeenCalledWith(
      { title: 'T', description: '', status: 'todo', deadline: null },
      { idempotencyKey: 'key-1', userId: 'user-9' },
    );
  });

  test('defaults the user id to "system" when options carry only a key', () => {
    repository.create.mockReturnValue({ task: { id: 1 }, replayed: false });

    service.createTask({ title: 'T' }, { idempotencyKey: 'key-1' });

    expect(repository.create).toHaveBeenCalledWith(
      { title: 'T', description: '', status: 'todo', deadline: null },
      { idempotencyKey: 'key-1', userId: 'system' },
    );
  });

  test('deletes by the exact id it was given', () => {
    repository.remove.mockReturnValue(true);

    service.deleteTask(5);

    expect(repository.remove).toHaveBeenCalledWith(5);
  });
});

describe('Task service: create result contract', () => {
  test('returns a keyed repository result unchanged, including the replay flag', () => {
    const replay = { task: { id: 3, title: 'T' }, replayed: true };
    repository.create.mockReturnValue(replay);

    expect(service.createTask({ title: 'T' }, { idempotencyKey: 'k' })).toBe(replay);
  });

  test('wraps a bare task from a repository without idempotency support', () => {
    const task = { id: 4, title: 'T' };
    repository.create.mockReturnValue(task);

    expect(service.createTask({ title: 'T' })).toEqual({ task, replayed: false });
  });

  test('does not mistake a task that merely has other fields for a wrapped result', () => {
    const task = { id: 4, title: 'T', replayed: true };
    repository.create.mockReturnValue(task);

    expect(service.createTask({ title: 'T' })).toEqual({ task, replayed: false });
  });

  test('lets repository errors propagate without logging success', () => {
    const failing = createTaskService({
      taskRepository: {
        ...repository,
        create: () => {
          throw new NotFoundError('boom');
        },
      },
      logger: createLogger({ level: 'debug', write: (line) => logs.push(JSON.parse(line)) }),
    });

    expectError(() => failing.createTask({ title: 'T' }), NotFoundError, 'boom');
    expect(entry('info', 'Task created')).toBeUndefined();
  });
});

describe('Task service: error contract', () => {
  test('raises NotFoundError for a missing task on get, update and delete', () => {
    repository.findById.mockReturnValue(undefined);
    repository.update.mockReturnValue(null);
    repository.remove.mockReturnValue(false);

    expectError(() => service.getTask(1), NotFoundError, 'Task not found');
    expectError(() => service.updateTask(1, { status: 'done' }), NotFoundError, 'Task not found');
    expectError(() => service.deleteTask(1), NotFoundError, 'Task not found');
  });

  test('raises ValidationError, never touching the repository, for invalid input', () => {
    expectError(() => service.getTasks('bad'), ValidationError, 'Invalid task status');
    expectError(() => service.createTask({}), ValidationError, 'Task title is required');
    expectError(() => service.updateTask(1, {}), ValidationError, 'At least one field is required');

    expect(repository.findAll).not.toHaveBeenCalled();
    expect(repository.create).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
  });

  test('does not log success for operations that failed', () => {
    repository.findById.mockReturnValue(undefined);
    repository.update.mockReturnValue(null);
    repository.remove.mockReturnValue(false);

    expect(() => service.getTask(1)).toThrow();
    expect(() => service.updateTask(1, { status: 'done' })).toThrow();
    expect(() => service.deleteTask(1)).toThrow();

    expect(entry('info', 'Task fetched')).toBeUndefined();
    expect(entry('info', 'Task updated')).toBeUndefined();
    expect(entry('info', 'Task deleted')).toBeUndefined();
  });
});

describe('Task service: logging', () => {
  test('logs the listing with the validated filter and the row count', () => {
    repository.findAll.mockReturnValue([{ id: 1 }, { id: 2 }]);

    service.getTasks('done');

    expect(entry('debug', 'Listing tasks')).toMatchObject({
      layer: 'service',
      operation: 'getTasks',
      statusFilter: 'done',
    });
    expect(entry('info', 'Tasks listed')).toMatchObject({
      layer: 'service',
      operation: 'getTasks',
      rows: 2,
    });
  });

  test('logs a fetched task with its id', () => {
    repository.findById.mockReturnValue({ id: 8 });

    service.getTask(8);

    expect(entry('debug', 'Fetching task')).toMatchObject({ operation: 'getTask', taskId: 8 });
    expect(entry('info', 'Task fetched')).toMatchObject({ operation: 'getTask', taskId: 8 });
  });

  test('logs whether a create is idempotent, and the replay flag, without task content', () => {
    repository.create.mockReturnValue({ task: { id: 6, title: 'Secret title' }, replayed: true });

    service.createTask({ title: 'Secret title' }, { idempotencyKey: 'k' });

    expect(entry('debug', 'Creating task')).toMatchObject({
      operation: 'createTask',
      idempotent: true,
    });
    expect(entry('info', 'Task created')).toMatchObject({
      operation: 'createTask',
      taskId: 6,
      replayed: true,
    });
    expect(JSON.stringify(logs)).not.toContain('Secret title');
  });

  test('logs a create without a key as non-idempotent and not replayed', () => {
    repository.create.mockReturnValue({ id: 2 });

    service.createTask({ title: 'T' });
    service.createTask({ title: 'T' }, { idempotencyKey: '' });

    const debugLogs = logs.filter((line) => line.message === 'Creating task');

    expect(debugLogs.map((line) => line.idempotent)).toEqual([false, false]);
    expect(entry('info', 'Task created')).toMatchObject({ taskId: 2, replayed: false });
  });

  test('logs updates and deletes with the task id', () => {
    repository.update.mockReturnValue({ id: 3 });
    repository.remove.mockReturnValue(true);

    service.updateTask(3, { status: 'done' });
    service.deleteTask(3);

    expect(entry('debug', 'Updating task')).toMatchObject({ operation: 'updateTask', taskId: 3 });
    expect(entry('info', 'Task updated')).toMatchObject({ operation: 'updateTask', taskId: 3 });
    expect(entry('debug', 'Deleting task')).toMatchObject({ operation: 'deleteTask', taskId: 3 });
    expect(entry('info', 'Task deleted')).toMatchObject({ operation: 'deleteTask', taskId: 3 });
  });
});
