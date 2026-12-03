import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { NotFoundError, ValidationError } from '../../src/errors/app-errors.js';
import { createLogger } from '../../src/logging/logger.js';
import { createTaskController } from '../../src/controllers/task.controller.js';

const taskService = {
  getTasks: jest.fn(),
  getTask: jest.fn(),
  createTask: jest.fn(),
  updateTask: jest.fn(),
  deleteTask: jest.fn(),
};

let controller;

beforeEach(() => {
  jest.clearAllMocks();
  controller = createTaskController({ taskService, logger: createLogger({ level: 'silent' }) });
});

function createRequest({ headers = {}, ...rest } = {}) {
  return {
    query: {},
    params: {},
    body: undefined,
    get: (name) => headers[name],
    ...rest,
  };
}

function createResponse() {
  return {
    statusCode: undefined,
    body: undefined,
    sent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    send() {
      this.sent = true;
      return this;
    },
  };
}

function capture(action) {
  try {
    action();
  } catch (error) {
    return error;
  }

  return undefined;
}

describe('GET /api/tasks', () => {
  test('forwards the status query and answers 200 with the list', () => {
    const tasks = [{ id: 1 }];
    taskService.getTasks.mockReturnValue(tasks);
    const res = createResponse();

    controller.getTasks(createRequest({ query: { status: 'done' } }), res);

    expect(taskService.getTasks).toHaveBeenCalledWith('done');
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(tasks);
  });

  test('passes undefined when there is no status filter', () => {
    taskService.getTasks.mockReturnValue([]);

    controller.getTasks(createRequest(), createResponse());

    expect(taskService.getTasks).toHaveBeenCalledWith(undefined);
  });
});

describe('task id handling', () => {
  test('converts the path id to a number before calling the service', () => {
    taskService.getTask.mockReturnValue({ id: 5 });
    taskService.updateTask.mockReturnValue({ id: 5 });

    controller.getTask(createRequest({ params: { id: '5' } }), createResponse());
    controller.updateTask(
      createRequest({ params: { id: '5' }, body: { status: 'done' } }),
      createResponse(),
    );
    controller.deleteTask(createRequest({ params: { id: '5' } }), createResponse());

    expect(taskService.getTask).toHaveBeenCalledWith(5);
    expect(taskService.updateTask).toHaveBeenCalledWith(5, { status: 'done' });
    expect(taskService.deleteTask).toHaveBeenCalledWith(5);
  });

  test.each(['abc', '0', '-1', '1.5', ''])(
    'rejects the id "%s" without reaching the service',
    (id) => {
      const req = createRequest({ params: { id } });

      for (const action of [controller.getTask, controller.updateTask, controller.deleteTask]) {
        expect(capture(() => action(req, createResponse()))).toBeInstanceOf(ValidationError);
      }

      expect(taskService.getTask).not.toHaveBeenCalled();
      expect(taskService.updateTask).not.toHaveBeenCalled();
      expect(taskService.deleteTask).not.toHaveBeenCalled();
    },
  );
});

describe('PATCH and DELETE responses', () => {
  test('PATCH answers 200 with the updated task', () => {
    const task = { id: 5, status: 'done' };
    taskService.updateTask.mockReturnValue(task);
    const res = createResponse();

    controller.updateTask(createRequest({ params: { id: '5' }, body: { status: 'done' } }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(task);
  });

  test('DELETE answers 204 with an empty body', () => {
    const res = createResponse();

    controller.deleteTask(createRequest({ params: { id: '5' } }), res);

    expect(res.statusCode).toBe(204);
    expect(res.sent).toBe(true);
    expect(res.body).toBeUndefined();
  });

  test('service errors are propagated, not turned into a success response', () => {
    const failing = createTaskController({
      taskService: {
        ...taskService,
        deleteTask: () => {
          throw new NotFoundError('Task not found');
        },
      },
      logger: createLogger({ level: 'silent' }),
    });
    const res = createResponse();

    expect(
      capture(() => failing.deleteTask(createRequest({ params: { id: '5' } }), res)),
    ).toBeInstanceOf(NotFoundError);
    expect(res.statusCode).toBeUndefined();
  });
});

describe('POST /api/tasks', () => {
  test('answers 201 for a new task and 200 for a replay, with the task as the body', () => {
    const task = { id: 9, title: 'T' };

    taskService.createTask.mockReturnValue({ task, replayed: false });
    const created = createResponse();
    controller.createTask(createRequest({ body: { title: 'T' } }), created);

    taskService.createTask.mockReturnValue({ task, replayed: true });
    const replayed = createResponse();
    controller.createTask(createRequest({ body: { title: 'T' } }), replayed);

    expect([created.statusCode, replayed.statusCode]).toEqual([201, 200]);
    expect(created.body).toBe(task);
    expect(replayed.body).toBe(task);
  });

  test('forwards the body, the idempotency key and the trusted user id', () => {
    taskService.createTask.mockReturnValue({ task: { id: 1 }, replayed: false });
    const body = { title: 'T' };

    controller.createTask(
      createRequest({
        body,
        headers: { 'Idempotency-Key': 'key-0001' },
        context: { userId: 'user-7' },
      }),
      createResponse(),
    );

    expect(taskService.createTask).toHaveBeenCalledWith(body, {
      idempotencyKey: 'key-0001',
      userId: 'user-7',
    });
  });

  test('uses the system user and no key when neither is supplied', () => {
    taskService.createTask.mockReturnValue({ task: { id: 1 }, replayed: false });

    controller.createTask(createRequest({ body: { title: 'T' } }), createResponse());
    controller.createTask(createRequest({ body: { title: 'T' }, context: {} }), createResponse());

    expect(taskService.createTask.mock.calls.map((call) => call[1])).toEqual([
      { idempotencyKey: undefined, userId: 'system' },
      { idempotencyKey: undefined, userId: 'system' },
    ]);
  });
});

describe('Idempotency-Key header contract', () => {
  const accepted = [
    ['a single character', 'a'],
    ['the lowest printable character "!"', '!'],
    ['the highest printable character "~"', '~'],
    ['punctuation and digits', 'order:2026-12/03_#1'],
    ['exactly 128 characters', 'k'.repeat(128)],
  ];
  const rejected = [
    ['an empty value', ''],
    ['129 characters', 'k'.repeat(129)],
    ['a space', ' '],
    ['an inner space', 'has space'],
    ['a tab', 'a\tb'],
    ['a trailing newline', 'key\n'],
    ['a DEL character', 'a\x7f'],
    ['a non-ASCII letter', 'ключ-1'],
  ];

  test.each(accepted)('accepts %s', (_label, key) => {
    taskService.createTask.mockReturnValue({ task: { id: 1 }, replayed: false });
    const res = createResponse();

    controller.createTask(
      createRequest({ body: { title: 'T' }, headers: { 'Idempotency-Key': key } }),
      res,
    );

    expect(res.statusCode).toBe(201);
    expect(taskService.createTask.mock.calls[0][1].idempotencyKey).toBe(key);
  });

  test.each(rejected)('rejects %s before the service is called', (_label, key) => {
    const res = createResponse();

    const error = capture(() =>
      controller.createTask(
        createRequest({ body: { title: 'T' }, headers: { 'Idempotency-Key': key } }),
        res,
      ),
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toBe('Invalid Idempotency-Key');
    expect(taskService.createTask).not.toHaveBeenCalled();
    expect(res.statusCode).toBeUndefined();
  });
});
