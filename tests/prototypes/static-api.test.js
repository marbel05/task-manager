import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, test } from '@jest/globals';
import { STATIC_TASKS } from '../../src/prototypes/static-tasks.js';
import { createStaticApp } from '../../src/prototypes/static-app.js';

let app;

beforeEach(() => {
  app = createStaticApp();
});

describe('Static prototype API', () => {
  test('reports its mode on /health', async () => {
    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'ok',
      application: 'Task Manager',
      mode: 'static-prototype',
    });
  });

  test('lists the static tasks newest first', async () => {
    const response = await request(app).get('/api/tasks');

    expect(response.status).toBe(200);
    expect(response.body.map((task) => task.id)).toEqual([3, 2, 1]);
  });

  test('filters by status', async () => {
    const response = await request(app).get('/api/tasks?status=done');

    expect(response.status).toBe(200);
    expect(response.body.map((task) => task.id)).toEqual([1]);
  });

  test('returns a task by ID', async () => {
    const response = await request(app).get('/api/tasks/2');

    expect(response.status).toBe(200);
    expect(response.body).toEqual(STATIC_TASKS[1]);
  });

  test('creates a task with the next ID', async () => {
    const response = await request(app).post('/api/tasks').send({ title: ' New ' });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ id: 4, title: 'New', status: 'todo', deadline: null });

    const list = await request(app).get('/api/tasks');

    expect(list.body).toHaveLength(4);
  });

  test('partially updates a task', async () => {
    const response = await request(app).patch('/api/tasks/3').send({ status: 'in_progress' });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: 3, status: 'in_progress' });
    expect(response.body.title).toBe(STATIC_TASKS[2].title);
  });

  test('deletes a task', async () => {
    const deleted = await request(app).delete('/api/tasks/1');
    const fetched = await request(app).get('/api/tasks/1');

    expect(deleted.status).toBe(204);
    expect(fetched.status).toBe(404);
  });

  test('keeps every app instance isolated and does not modify the static seed data', async () => {
    await request(app).delete('/api/tasks/1');
    await request(app).patch('/api/tasks/2').send({ title: 'Changed' });

    const freshApp = createStaticApp();
    const response = await request(freshApp).get('/api/tasks');

    expect(response.body).toHaveLength(3);
    expect(STATIC_TASKS[1].title).toBe('Implement the REST API');
  });

  test('validates input with the same messages as the real API', async () => {
    const responses = await Promise.all([
      request(app).post('/api/tasks').send({ description: 'no title' }),
      request(app).post('/api/tasks').send({ title: 'T', status: 'x' }),
      request(app).post('/api/tasks').send({ title: 'T', deadline: 'soon' }),
      request(app).patch('/api/tasks/1').send({}),
      request(app).patch('/api/tasks/1').send({ unknown: true }),
      request(app).get('/api/tasks?status=x'),
      request(app).get('/api/tasks/abc'),
    ]);

    expect(responses.map((response) => [response.status, response.body.error])).toEqual([
      [400, 'Task title is required'],
      [400, 'Invalid task status'],
      [400, 'Deadline must be a valid ISO 8601 date'],
      [400, 'At least one field is required'],
      [400, 'At least one supported field is required'],
      [400, 'Invalid task status'],
      [400, 'Invalid task ID'],
    ]);
  });

  test('returns JSON errors for missing tasks, invalid JSON and unknown routes', async () => {
    const missing = await request(app).get('/api/tasks/999');
    const invalidJson = await request(app)
      .post('/api/tasks')
      .set('Content-Type', 'application/json')
      .send('{"title":');
    const unknown = await request(app).get('/nope');

    expect([missing.status, missing.body]).toEqual([404, { error: 'Task not found' }]);
    expect([invalidJson.status, invalidJson.body]).toEqual([400, { error: 'Invalid JSON body' }]);
    expect([unknown.status, unknown.body]).toEqual([404, { error: 'Route not found' }]);
  });
});

describe('Static prototype independence', () => {
  const prototypeDirectory = path.resolve('src', 'prototypes');
  const sources = fs
    .readdirSync(prototypeDirectory)
    .filter((file) => file.endsWith('.js'))
    .map((file) => ({ file, text: fs.readFileSync(path.join(prototypeDirectory, file), 'utf8') }));

  test.each(sources.map(({ file, text }) => [file, text]))(
    '%s does not import the database layer',
    (_file, text) => {
      expect(text).not.toMatch(/better-sqlite3/);
      expect(text).not.toMatch(/config\/database/);
      expect(text).not.toMatch(/repositories\/task\.repository/);
      expect(text).not.toMatch(/container\.js/);
    },
  );

  test('the module graph does not load better-sqlite3', async () => {
    const { builtinModules } = await import('node:module');
    const seen = new Set();
    const queue = sources.map(({ file }) => path.join(prototypeDirectory, file));

    while (queue.length > 0) {
      const current = queue.pop();

      if (seen.has(current)) {
        continue;
      }

      seen.add(current);

      const text = fs.readFileSync(current, 'utf8');

      for (const [, specifier] of text.matchAll(/from\s+'([^']+)'/g)) {
        if (specifier.startsWith('.')) {
          queue.push(path.resolve(path.dirname(current), specifier));
        } else {
          expect(specifier).not.toBe('better-sqlite3');
          expect(builtinModules.concat(['express'])).toContain(specifier.replace(/^node:/, ''));
        }
      }
    }
  });
});
