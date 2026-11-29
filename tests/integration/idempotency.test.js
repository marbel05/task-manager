import request from 'supertest';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { createTestContext } from '../helpers/test-app.js';

let context;
beforeEach(() => {
  context = createTestContext();
});
afterEach(() => context.close());
const payload = { title: 'Idempotent task', description: 'Same request' };

describe('POST /api/tasks idempotency', () => {
  test('creates a task and stores the operation result on first request', async () => {
    const response = await request(context.app)
      .post('/api/tasks')
      .set('Idempotency-Key', 'key-first-0001')
      .send(payload);
    expect(response.status).toBe(201);
    expect(
      context.db.prepare('SELECT COUNT(*) AS count FROM idempotency_records').get().count,
    ).toBe(1);
  });
  test('replays the previous response without creating a duplicate', async () => {
    const first = await request(context.app)
      .post('/api/tasks')
      .set('Idempotency-Key', 'key-replay-0001')
      .send(payload);
    const replay = await request(context.app)
      .post('/api/tasks')
      .set('Idempotency-Key', 'key-replay-0001')
      .send(payload);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    expect(context.db.prepare('SELECT COUNT(*) AS count FROM tasks').get().count).toBe(1);
  });
  test('serializes concurrent requests with the same key into one create', async () => {
    const send = () =>
      request(context.app)
        .post('/api/tasks')
        .set('Idempotency-Key', 'key-parallel-0001')
        .send(payload);
    const responses = await Promise.all([send(), send()]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 201]);
    expect(responses[0].body).toEqual(responses[1].body);
    expect(context.db.prepare('SELECT COUNT(*) AS count FROM tasks').get().count).toBe(1);
  });
  test('returns 409 when the same key is used with a different payload', async () => {
    await request(context.app)
      .post('/api/tasks')
      .set('Idempotency-Key', 'key-conflict-0001')
      .send(payload);
    const response = await request(context.app)
      .post('/api/tasks')
      .set('Idempotency-Key', 'key-conflict-0001')
      .send({ title: 'Different' });
    expect(response.status).toBe(409);
    expect(context.db.prepare('SELECT COUNT(*) AS count FROM tasks').get().count).toBe(1);
  });
  test('scopes keys to the trusted user context, not an HTTP user header', async () => {
    const { createRequestContextMiddleware } =
      await import('../../src/middleware/request-context.js');
    const { createApplication } = await import('../../src/container.js');
    const base = createRequestContextMiddleware();
    let trustedUser = 'user-a';
    const trustedContext = (req, res, next) => {
      req.authenticatedUser = { id: trustedUser };
      base(req, res, next);
    };
    const app = createApplication({
      db: context.db,
      logger: context.logger,
      requestContext: trustedContext,
    });
    const a = await request(app)
      .post('/api/tasks')
      .set('X-User-Id', 'spoof')
      .set('Idempotency-Key', 'shared-key-0001')
      .send(payload);
    trustedUser = 'user-b';
    const b = await request(app)
      .post('/api/tasks')
      .set('X-User-Id', 'spoof')
      .set('Idempotency-Key', 'shared-key-0001')
      .send(payload);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(context.db.prepare('SELECT COUNT(*) AS count FROM tasks').get().count).toBe(2);
  });
  test('rolls back task and idempotency result together on transaction failure', async () => {
    context.db.exec(
      `CREATE TRIGGER reject_idempotency BEFORE INSERT ON idempotency_records BEGIN SELECT RAISE(ABORT, 'forced failure'); END`,
    );
    const response = await request(context.app)
      .post('/api/tasks')
      .set('Idempotency-Key', 'key-rollback-0001')
      .send(payload);
    expect(response.status).toBe(500);
    expect(context.db.prepare('SELECT COUNT(*) AS count FROM tasks').get().count).toBe(0);
    expect(
      context.db.prepare('SELECT COUNT(*) AS count FROM idempotency_records').get().count,
    ).toBe(0);
  });
  test('requests without a key remain supported and create independent tasks', async () => {
    const a = await request(context.app).post('/api/tasks').send(payload);
    const b = await request(context.app).post('/api/tasks').send(payload);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body.id).not.toBe(b.body.id);
    expect(
      context.db.prepare('SELECT COUNT(*) AS count FROM idempotency_records').get().count,
    ).toBe(0);
  });
  test('rejects malformed keys', async () => {
    const response = await request(context.app)
      .post('/api/tasks')
      .set('Idempotency-Key', 'has spaces')
      .send(payload);
    expect(response.status).toBe(400);
  });
});
