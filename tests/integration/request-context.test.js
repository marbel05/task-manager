import request from 'supertest';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { createTestContext } from '../helpers/test-app.js';

let context;

beforeEach(() => {
  context = createTestContext();
});

afterEach(() => {
  context.close();
});

describe('Request context', () => {
  test('generates a businessProcessId and returns it in X-Request-Id', async () => {
    const response = await request(context.app).get('/health');

    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('creates requestId, businessProcessId and userId for every request', async () => {
    const response = await request(context.app).get('/health');
    const id = response.headers['x-request-id'];

    expect(response.headers['x-business-process-id']).toBe(id);
    expect(context.logs.length).toBeGreaterThan(0);
    expect(
      context.logs.every(
        (entry) =>
          entry.requestId === id && entry.businessProcessId === id && entry.userId === 'system',
      ),
    ).toBe(true);
  });

  test('accepts a valid X-Business-Process-Id that differs from the requestId', async () => {
    const response = await request(context.app)
      .get('/health')
      .set('X-Request-Id', 'request-id-0001')
      .set('X-Business-Process-Id', 'order-flow-0042');

    expect(response.headers['x-request-id']).toBe('request-id-0001');
    expect(response.headers['x-business-process-id']).toBe('order-flow-0042');
    expect(
      context.logs.every(
        (entry) =>
          entry.requestId === 'request-id-0001' && entry.businessProcessId === 'order-flow-0042',
      ),
    ).toBe(true);
  });

  test('replaces an invalid X-Business-Process-Id with the requestId', async () => {
    const response = await request(context.app)
      .get('/health')
      .set('X-Request-Id', 'request-id-0002')
      .set('X-Business-Process-Id', 'bad id!');

    expect(response.headers['x-business-process-id']).toBe('request-id-0002');
  });

  test('accepts a valid X-Request-Id', async () => {
    const response = await request(context.app)
      .get('/health')
      .set('X-Request-Id', 'client-id-12345');

    expect(response.headers['x-request-id']).toBe('client-id-12345');
    expect(context.logs.every((entry) => entry.businessProcessId === 'client-id-12345')).toBe(true);
  });

  test.each(['short', 'has spaces in it', 'x'.repeat(65), 'bad/chars/in/id'])(
    'replaces the invalid X-Request-Id "%s"',
    async (value) => {
      const response = await request(context.app).get('/health').set('X-Request-Id', value);

      expect(response.headers['x-request-id']).not.toBe(value);
      expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    },
  );

  test('uses the default initiator because authentication is not implemented', async () => {
    await request(context.app).get('/api/tasks').set('X-User-Id', 'spoofed');

    expect(context.logs.length).toBeGreaterThan(0);
    expect(context.logs.every((entry) => entry.userId === 'system')).toBe(true);
  });

  test('adds the context to logs of every layer', async () => {
    const response = await request(context.app)
      .post('/api/tasks')
      .set('X-Request-Id', 'all-layers-0001')
      .send({ title: 'Layered' });

    const layers = new Set(
      context.logs
        .filter((entry) => entry.businessProcessId === 'all-layers-0001')
        .map((entry) => entry.layer),
    );

    expect(response.status).toBe(201);
    expect([...layers].sort()).toEqual(['controller', 'http', 'repository', 'service']);
  });

  test('keeps the context for body parsing errors', async () => {
    await request(context.app)
      .post('/api/tasks')
      .set('Content-Type', 'application/json')
      .set('X-Request-Id', 'bad-json-0001')
      .send('{"title":');

    const rejection = context.logs.find((entry) => entry.message === 'Request rejected');

    expect(rejection).toMatchObject({ businessProcessId: 'bad-json-0001', status: 400 });
  });

  test('does not mix businessProcessId between parallel requests', async () => {
    const count = 25;
    const ids = [];

    for (let index = 0; index < count; index += 1) {
      const created = await request(context.app)
        .post('/api/tasks')
        .send({ title: `Task ${index}` });

      ids.push(created.body.id);
    }

    context.logs.length = 0;

    const requestIds = ids.map((id, index) => `parallel-${String(index).padStart(3, '0')}-${id}`);
    const responses = await Promise.all(
      ids.map((id, index) =>
        request(context.app)
          .patch(`/api/tasks/${id}`)
          .set('X-Request-Id', requestIds[index])
          .send({ status: 'in_progress' }),
      ),
    );

    responses.forEach((response, index) => {
      expect(response.status).toBe(200);
      expect(response.headers['x-request-id']).toBe(requestIds[index]);
    });

    const expectedIdByTask = new Map(ids.map((id, index) => [id, requestIds[index]]));

    expect(context.logs.every((entry) => requestIds.includes(entry.businessProcessId))).toBe(true);

    ids.forEach((id, index) => {
      const own = context.logs.filter((entry) => entry.businessProcessId === requestIds[index]);

      expect(own.length).toBeGreaterThanOrEqual(8);
      expect(own.every((entry) => entry.taskId === undefined || entry.taskId === id)).toBe(true);
    });

    context.logs
      .filter((entry) => entry.taskId !== undefined)
      .forEach((entry) => {
        expect(entry.businessProcessId).toBe(expectedIdByTask.get(entry.taskId));
      });
  });
});
