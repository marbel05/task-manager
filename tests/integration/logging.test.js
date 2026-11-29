import request from 'supertest';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { createTestContext, flushLogs } from '../helpers/test-app.js';

const ID = 'logging-test-0001';
const ALL_LAYERS = ['controller', 'http', 'repository', 'service'];

let context;

beforeEach(() => {
  context = createTestContext();
});

afterEach(() => {
  context.close();
});

function seedTask() {
  return context.db.prepare("INSERT INTO tasks (title) VALUES ('Seed')").run().lastInsertRowid;
}

function layersOf(records) {
  return [...new Set(records.map((record) => record.layer).filter(Boolean))].sort();
}

const scenarios = [
  ['GET /health', () => request(context.app).get('/health'), 200, ['http']],
  ['list tasks', () => request(context.app).get('/api/tasks'), 200, ALL_LAYERS],
  ['filter tasks', () => request(context.app).get('/api/tasks?status=todo'), 200, ALL_LAYERS],
  ['get a task', () => request(context.app).get(`/api/tasks/${seedTask()}`), 200, ALL_LAYERS],
  [
    'create a task',
    () => request(context.app).post('/api/tasks').send({ title: 'New' }),
    201,
    ALL_LAYERS,
  ],
  [
    'update a task',
    () => request(context.app).patch(`/api/tasks/${seedTask()}`).send({ status: 'done' }),
    200,
    ALL_LAYERS,
  ],
  ['delete a task', () => request(context.app).delete(`/api/tasks/${seedTask()}`), 204, ALL_LAYERS],
  ['missing task', () => request(context.app).get('/api/tasks/999'), 404, ALL_LAYERS],
  [
    'service validation error',
    () => request(context.app).post('/api/tasks').send({ description: 'no title' }),
    400,
    ['controller', 'http', 'service'],
  ],
  ['controller validation error', () => request(context.app).get('/api/tasks/abc'), 400, ['http']],
  [
    'invalid JSON',
    () =>
      request(context.app)
        .post('/api/tasks')
        .set('Content-Type', 'application/json')
        .send('{"title":'),
    400,
    ['http'],
  ],
  ['unknown route', () => request(context.app).get('/no/such/route'), 404, ['http']],
  [
    'database failure',
    () => {
      context.db.exec('DROP TABLE tasks');

      return request(context.app).get('/api/tasks');
    },
    500,
    ALL_LAYERS,
  ],
];

describe('businessProcessId in every log record', () => {
  test.each(scenarios)('%s', async (_name, perform, expectedStatus, expectedLayers) => {
    // seedTask() may run inside perform(), so prepare the tables first and clear the logs.
    context.clearLogs();

    const response = await perform();
    await flushLogs();

    expect(response.status).toBe(expectedStatus);
    expect(context.logs.length).toBeGreaterThan(0);

    // 1. Each output line is one JSON object.
    context.lines.forEach((line) => {
      expect(line.endsWith('\n')).toBe(true);
      expect(Array.isArray(JSON.parse(line))).toBe(false);
      expect(typeof JSON.parse(line)).toBe('object');
    });

    // 2. Every record carries the identifiers of the request.
    context.logs.forEach((record) => {
      expect(typeof record.businessProcessId).toBe('string');
      expect(record.businessProcessId).not.toBe('');
      expect(typeof record.requestId).toBe('string');
      expect(record.userId).toBe('system');
      expect(typeof record.time).toBe('string');
      expect(['debug', 'info', 'warn', 'error']).toContain(record.level);
      expect(typeof record.message).toBe('string');
    });

    // 3. All records of one request share one id and can be found by it.
    const ids = new Set(context.logs.map((record) => record.businessProcessId));

    expect(ids.size).toBe(1);
    expect(response.headers['x-business-process-id']).toBe([...ids][0]);

    // 4. The expected layers took part and the request was started and completed.
    expect(layersOf(context.logs)).toEqual(expect.arrayContaining(expectedLayers));
    expect(context.logs.some((record) => record.message === 'Request started')).toBe(true);
    expect(context.logs.find((record) => record.message === 'Request completed')).toMatchObject({
      layer: 'http',
      status: expectedStatus,
    });
  });
});

describe('log content per layer', () => {
  test('every successful operation logs start and result on each layer and for the database', async () => {
    const created = await request(context.app)
      .post('/api/tasks')
      .set('X-Request-Id', ID)
      .send({ title: 'Layered' });

    await flushLogs();

    const own = context.logs.filter((record) => record.businessProcessId === ID);
    const byLayer = (layer) => own.filter((record) => record.layer === layer);

    expect(created.status).toBe(201);
    expect(byLayer('http').map((record) => record.message)).toEqual([
      'Request started',
      'Request completed',
    ]);
    expect(byLayer('controller').map((record) => [record.level, record.message])).toEqual([
      ['debug', 'Handling request'],
      ['info', 'Request handled'],
    ]);
    expect(byLayer('service').map((record) => [record.level, record.message])).toEqual([
      ['debug', 'Creating task'],
      ['info', 'Task created'],
    ]);
    expect(byLayer('repository').map((record) => [record.level, record.message])).toEqual([
      ['debug', 'Database operation started'],
      ['info', 'Database operation completed'],
    ]);
  });

  test('database records contain the operation, the result and the duration', async () => {
    const created = await request(context.app).post('/api/tasks').send({ title: 'Task' });

    context.clearLogs();

    await request(context.app).get('/api/tasks').set('X-Request-Id', ID);
    await request(context.app).get(`/api/tasks/${created.body.id}`).set('X-Request-Id', ID);
    await request(context.app)
      .patch(`/api/tasks/${created.body.id}`)
      .set('X-Request-Id', ID)
      .send({ status: 'done' });
    await request(context.app).delete(`/api/tasks/${created.body.id}`).set('X-Request-Id', ID);

    const completed = context.logs.filter(
      (record) => record.message === 'Database operation completed',
    );

    expect(completed.map((record) => record.operation)).toEqual([
      'findAll',
      'findById',
      'update',
      'remove',
    ]);
    completed.forEach((record) => {
      expect(record.businessProcessId).toBe(ID);
      expect(typeof record.durationMs).toBe('number');
      expect(record.durationMs).toBeGreaterThanOrEqual(0);
    });
    expect(completed[0]).toMatchObject({ rows: 1 });
    expect(completed[1]).toMatchObject({ found: true, taskId: created.body.id });
    expect(completed[3]).toMatchObject({ deleted: true });
  });

  test('database failures are logged with the context, the operation and the duration', async () => {
    context.db.exec('DROP TABLE tasks');

    await request(context.app).get('/api/tasks').set('X-Request-Id', ID);
    await flushLogs();

    const failure = context.logs.find((record) => record.message === 'Database operation failed');
    const request500 = context.logs.find((record) => record.message === 'Request failed');

    expect(failure).toMatchObject({
      level: 'error',
      layer: 'repository',
      operation: 'findAll',
      businessProcessId: ID,
    });
    expect(typeof failure.durationMs).toBe('number');
    expect(request500).toMatchObject({ level: 'error', status: 500, businessProcessId: ID });
  });

  test('client errors are logged centrally at warn level with the context', async () => {
    await request(context.app).get('/api/tasks/999').set('X-Request-Id', ID);

    const rejected = context.logs.find((record) => record.message === 'Request rejected');

    expect(rejected).toMatchObject({
      level: 'warn',
      layer: 'http',
      status: 404,
      businessProcessId: ID,
      error: { name: 'NotFoundError', message: 'Task not found' },
    });
  });

  test('all records of one request can be found by its businessProcessId among many requests', async () => {
    for (let index = 0; index < 10; index += 1) {
      await request(context.app)
        .post('/api/tasks')
        .set('X-Request-Id', `sequence-${String(index).padStart(3, '0')}-id`)
        .send({ title: `Task ${index}` });
    }

    await flushLogs();

    for (let index = 0; index < 10; index += 1) {
      const id = `sequence-${String(index).padStart(3, '0')}-id`;
      const own = context.logs.filter((record) => record.businessProcessId === id);

      expect(layersOf(own)).toEqual(ALL_LAYERS);
      expect(own.map((record) => record.message)).toContain('Database operation completed');
    }
  });
});

describe('sensitive data', () => {
  test('tokens, passwords, headers and task content never reach the logs', async () => {
    await request(context.app)
      .post('/api/tasks')
      .set('Authorization', 'Bearer super-secret-token-123')
      .set('Cookie', 'session=cookie-secret-456')
      .set('X-Request-Id', ID)
      .set('Idempotency-Key', 'idempotency-secret-123')
      .send({
        title: 'Confidential title',
        description: 'Confidential description',
        password: 'hunter2-password',
        token: 'body-token-789',
      });

    await request(context.app)
      .post('/api/tasks')
      .set('Authorization', 'Bearer super-secret-token-123')
      .set('Content-Type', 'application/json')
      .send('{"password":hunter2-password}');

    await request(context.app).get('/api/tasks?status=query-secret-value');
    await flushLogs();

    const output = context.lines.join('');

    [
      'super-secret-token-123',
      'cookie-secret-456',
      'Confidential title',
      'Confidential description',
      'hunter2-password',
      'body-token-789',
      'query-secret-value',
      'idempotency-secret-123',
    ].forEach((secret) => {
      expect(output).not.toContain(secret);
    });
  });
});
