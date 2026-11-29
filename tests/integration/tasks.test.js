import request from 'supertest';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/logging/logger.js';
import { createTestContext } from '../helpers/test-app.js';

let context;
let app;

beforeEach(() => {
  context = createTestContext();
  app = context.app;
});

afterEach(() => {
  context.close();
});

async function createTask(body) {
  const response = await request(app).post('/api/tasks').send(body);

  return response.body;
}

describe('Tasks API', () => {
  test('creates a task', async () => {
    const response = await request(app).post('/api/tasks').send({
      title: 'Test task',
      description: 'Test description',
      status: 'todo',
    });

    expect(response.status).toBe(201);
    expect(response.body.title).toBe('Test task');
    expect(response.body.status).toBe('todo');
    expect(response.body.id).toBeDefined();
  });

  test('returns the list of tasks', async () => {
    await request(app).post('/api/tasks').send({
      title: 'First task',
    });

    const response = await request(app).get('/api/tasks');

    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0].title).toBe('First task');
  });

  test('filters tasks by status', async () => {
    await request(app).post('/api/tasks').send({
      title: 'Task to do',
      status: 'todo',
    });

    await request(app).post('/api/tasks').send({
      title: 'Task in progress',
      status: 'in_progress',
    });

    const response = await request(app).get('/api/tasks?status=todo');

    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0].title).toBe('Task to do');
  });

  test('returns a task by ID', async () => {
    const created = await createTask({ title: 'Find me', deadline: '2026-12-31' });

    const response = await request(app).get(`/api/tasks/${created.id}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      id: created.id,
      title: 'Find me',
      deadline: '2026-12-31',
    });
  });

  test('updates a task', async () => {
    const created = await request(app).post('/api/tasks').send({
      title: 'Original title',
    });

    const response = await request(app)
      .patch(`/api/tasks/${created.body.id}`)
      .send({ status: 'done' });

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('done');
    expect(response.body.title).toBe('Original title');
  });

  test('clears the deadline with null', async () => {
    const created = await createTask({ title: 'With deadline', deadline: '2026-12-31T18:30:00Z' });

    const response = await request(app).patch(`/api/tasks/${created.id}`).send({ deadline: null });

    expect(response.status).toBe(200);
    expect(response.body.deadline).toBeNull();
  });

  test('deletes a task', async () => {
    const created = await request(app).post('/api/tasks').send({
      title: 'Task to delete',
    });

    const response = await request(app).delete(`/api/tasks/${created.body.id}`);

    expect(response.status).toBe(204);

    const list = await request(app).get('/api/tasks');

    expect(list.body).toHaveLength(0);
  });
});

describe('Validation errors', () => {
  test('rejects a task without a title', async () => {
    const response = await request(app).post('/api/tasks').send({
      description: 'Missing title',
    });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Task title is required');
  });

  test.each([
    [{ title: 'Task', status: 'unknown' }, 'Invalid task status'],
    [{ title: 'Task', description: 42 }, 'Description must be a string'],
    [{ title: 'Task', description: null }, 'Description must be a string'],
    [{ title: 'Task', deadline: 20261231 }, 'Deadline must be a string or null'],
    [{ title: 'Task', deadline: { day: 31 } }, 'Deadline must be a string or null'],
    [{ title: 'Task', deadline: 'tomorrow' }, 'Deadline must be a valid ISO 8601 date'],
    [{ title: 'Task', deadline: '2026-02-30' }, 'Deadline must be a valid ISO 8601 date'],
    [{ title: 'Task', deadline: '' }, 'Deadline must be a valid ISO 8601 date'],
  ])('rejects invalid create body %j', async (body, message) => {
    const response = await request(app).post('/api/tasks').send(body);

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: message });
  });

  test('rejects an invalid status filter', async () => {
    const response = await request(app).get('/api/tasks?status=unknown');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'Invalid task status' });
  });

  test.each(['abc', '0', '-1', '1.5'])('rejects the invalid task ID "%s"', async (id) => {
    const responses = await Promise.all([
      request(app).get(`/api/tasks/${id}`),
      request(app).patch(`/api/tasks/${id}`).send({ status: 'done' }),
      request(app).delete(`/api/tasks/${id}`),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: 'Invalid task ID' });
    }
  });

  test('rejects PATCH with an empty body', async () => {
    const created = await createTask({ title: 'Task' });

    const response = await request(app).patch(`/api/tasks/${created.id}`).send({});

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'At least one field is required' });
  });

  test('rejects PATCH with only unknown fields', async () => {
    const created = await createTask({ title: 'Task' });

    const response = await request(app).patch(`/api/tasks/${created.id}`).send({ unknown: true });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'At least one supported field is required' });
  });

  test.each([
    [{ title: '   ' }, 'Task title cannot be empty'],
    [{ title: null }, 'Task title cannot be empty'],
    [{ status: 'unknown' }, 'Invalid task status'],
    [{ description: 5 }, 'Description must be a string'],
    [{ deadline: 5 }, 'Deadline must be a string or null'],
    [{ deadline: '2026-13-01' }, 'Deadline must be a valid ISO 8601 date'],
  ])('rejects invalid PATCH body %j', async (body, message) => {
    const created = await createTask({ title: 'Task' });

    const response = await request(app).patch(`/api/tasks/${created.id}`).send(body);

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: message });
  });

  test('does not modify the task when PATCH validation fails', async () => {
    const created = await createTask({ title: 'Stable', status: 'todo' });

    await request(app).patch(`/api/tasks/${created.id}`).send({ title: 'Changed', status: 'bad' });

    const response = await request(app).get(`/api/tasks/${created.id}`);

    expect(response.body).toMatchObject({ title: 'Stable', status: 'todo' });
  });
});

describe('Not found and malformed requests', () => {
  test('returns 404 for a missing task', async () => {
    const responses = await Promise.all([
      request(app).get('/api/tasks/999'),
      request(app).patch('/api/tasks/999').send({ status: 'done' }),
      request(app).delete('/api/tasks/999'),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: 'Task not found' });
    }
  });

  test('returns a JSON 404 for an unknown route', async () => {
    const response = await request(app).get('/api/unknown');

    expect(response.status).toBe(404);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body).toEqual({ error: 'Route not found' });
  });

  test('returns 400 for invalid JSON', async () => {
    const response = await request(app)
      .post('/api/tasks')
      .set('Content-Type', 'application/json')
      .send('{"title":');

    expect(response.status).toBe(400);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body).toEqual({ error: 'Invalid JSON body' });
  });

  test('returns 400 when the body is missing', async () => {
    const response = await request(app).post('/api/tasks');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'Task title is required' });
  });
});

describe('Server errors', () => {
  test('returns 500 without internal details when the database fails', async () => {
    context.db.exec('DROP TABLE tasks');

    const response = await request(app).get('/api/tasks');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Database error' });
    expect(JSON.stringify(response.body)).not.toContain('no such table');

    const failure = context.logs.find((entry) => entry.message === 'Database operation failed');

    expect(failure).toMatchObject({
      level: 'error',
      layer: 'repository',
      operation: 'findAll',
    });
    expect(failure.error.message).toContain('no such table');
  });

  test('returns 500 for unexpected internal errors', async () => {
    const failingController = {
      getTasks: () => {
        throw new TypeError('unexpected failure');
      },
      getTask: () => {},
      createTask: () => {},
      updateTask: () => {},
      deleteTask: () => {},
    };
    const logs = [];
    const logger = createLogger({ write: (line) => logs.push(JSON.parse(line)) });
    const failingApp = createApp({ logger, taskController: failingController });

    const response = await request(failingApp).get('/api/tasks');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Internal server error' });
    expect(logs.some((entry) => entry.level === 'error' && entry.status === 500)).toBe(true);
  });
  test('returns 500 and keeps working for other requests after the connection is closed', async () => {
    context.db.close();

    const response = await request(app).get('/api/tasks');
    const health = await request(app).get('/health');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Database error' });
    expect(health.status).toBe(200);
  });
});

describe('Edge cases', () => {
  test('returns an empty array when there are no tasks', async () => {
    const response = await request(app).get('/api/tasks');

    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  test('rejects a body larger than 100 KB with 413', async () => {
    const response = await request(app)
      .post('/api/tasks')
      .send({ title: 'x'.repeat(200_000) });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: 'Request body is too large' });
  });

  test('ignores a body with another content type', async () => {
    const response = await request(app)
      .post('/api/tasks')
      .set('Content-Type', 'text/plain')
      .send('{"title":"Plain text"}');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'Task title is required' });
  });

  test('keeps data, creation time, and other fields when only one field is updated', async () => {
    const created = await createTask({
      title: 'Keep',
      description: 'Text',
      deadline: '2026-12-31',
    });

    const response = await request(app).patch(`/api/tasks/${created.id}`).send({ status: 'done' });

    expect(response.body).toMatchObject({
      title: 'Keep',
      description: 'Text',
      deadline: '2026-12-31',
      created_at: created.created_at,
    });
  });

  test('repeated POST creates duplicates (POST is not idempotent)', async () => {
    const first = await request(app).post('/api/tasks').send({ title: 'Same' });
    const second = await request(app).post('/api/tasks').send({ title: 'Same' });
    const list = await request(app).get('/api/tasks');

    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.body.id).not.toBe(second.body.id);
    expect(list.body).toHaveLength(2);
  });

  test('repeated PATCH with the same body gives the same data', async () => {
    const created = await createTask({ title: 'Task' });

    const first = await request(app).patch(`/api/tasks/${created.id}`).send({ status: 'done' });
    const second = await request(app).patch(`/api/tasks/${created.id}`).send({ status: 'done' });

    expect({ ...second.body, updated_at: null }).toEqual({ ...first.body, updated_at: null });
  });

  test('repeated DELETE returns 204 and then 404', async () => {
    const created = await createTask({ title: 'Task' });

    const first = await request(app).delete(`/api/tasks/${created.id}`);
    const second = await request(app).delete(`/api/tasks/${created.id}`);

    expect([first.status, second.status]).toEqual([204, 404]);
  });

  test('parallel creates produce distinct IDs and no lost rows', async () => {
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        request(app)
          .post('/api/tasks')
          .send({ title: `Parallel ${index}` }),
      ),
    );
    const ids = responses.map((response) => response.body.id);
    const list = await request(app).get('/api/tasks');

    expect(responses.every((response) => response.status === 201)).toBe(true);
    expect(new Set(ids).size).toBe(20);
    expect(list.body).toHaveLength(20);
  });

  test('parallel updates of different fields of one task are not lost', async () => {
    const created = await createTask({ title: 'Original' });

    await Promise.all([
      request(app).patch(`/api/tasks/${created.id}`).send({ title: 'Changed title' }),
      request(app).patch(`/api/tasks/${created.id}`).send({ status: 'done' }),
      request(app).patch(`/api/tasks/${created.id}`).send({ description: 'Changed text' }),
    ]);

    const response = await request(app).get(`/api/tasks/${created.id}`);

    expect(response.body).toMatchObject({
      title: 'Changed title',
      status: 'done',
      description: 'Changed text',
    });
  });
});
