import { afterEach, describe, expect, test } from '@jest/globals';
import { createStaticApp } from '../../src/prototypes/static-app.js';
import { STATIC_TASKS } from '../../src/prototypes/static-tasks.js';

const servers = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    });
  }
});

/** Starts a prototype on a real TCP port and returns a small client for it. */
async function startPrototype() {
  const server = createStaticApp().listen(0, '127.0.0.1');

  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));

  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    base,
    get: (path) => fetch(`${base}${path}`),
    send: (method, path, body) =>
      fetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    remove: (path) => fetch(`${base}${path}`, { method: 'DELETE' }),
  };
}

describe('Static prototype over a real HTTP connection', () => {
  test('supports the complete CRUD flow', async () => {
    const api = await startPrototype();

    expect((await api.get('/health')).status).toBe(200);

    const list = await (await api.get('/api/tasks')).json();
    expect(list.map((task) => task.id)).toEqual([3, 2, 1]);

    const filtered = await (await api.get('/api/tasks?status=in_progress')).json();
    expect(filtered.map((task) => task.id)).toEqual([2]);

    const single = await api.get('/api/tasks/1');
    expect(single.status).toBe(200);
    expect((await single.json()).title).toBe(STATIC_TASKS[0].title);

    const created = await api.send('POST', '/api/tasks', {
      title: 'From HTTP',
      deadline: '2027-01-01',
    });
    const createdBody = await created.json();
    expect(created.status).toBe(201);
    expect(createdBody).toMatchObject({ id: 4, title: 'From HTTP', deadline: '2027-01-01' });

    const updated = await api.send('PATCH', `/api/tasks/${createdBody.id}`, { status: 'done' });
    expect(updated.status).toBe(200);
    expect((await updated.json()).status).toBe('done');

    const deleted = await api.remove(`/api/tasks/${createdBody.id}`);
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
    expect((await api.get(`/api/tasks/${createdBody.id}`)).status).toBe(404);
  });

  test('returns JSON errors with the documented statuses', async () => {
    const api = await startPrototype();

    const cases = [
      [await api.get('/api/tasks/999'), 404, { error: 'Task not found' }],
      [await api.get('/api/tasks/abc'), 400, { error: 'Invalid task ID' }],
      [await api.get('/api/tasks?status=bad'), 400, { error: 'Invalid task status' }],
      [
        await api.send('POST', '/api/tasks', { title: '' }),
        400,
        { error: 'Task title is required' },
      ],
      [
        await api.send('PATCH', '/api/tasks/1', {}),
        400,
        { error: 'At least one field is required' },
      ],
      [await api.send('POST', '/api/tasks', '{"title":'), 400, { error: 'Invalid JSON body' }],
      [await api.get('/missing'), 404, { error: 'Route not found' }],
    ];

    for (const [response, status, body] of cases) {
      expect(response.status).toBe(status);
      expect(response.headers.get('content-type')).toMatch(/application\/json/);
      expect(await response.json()).toEqual(body);
    }
  });

  test('returns the request id headers', async () => {
    const api = await startPrototype();
    const response = await fetch(`${api.base}/health`, {
      headers: { 'X-Request-Id': 'prototype-req-01' },
    });

    expect(response.headers.get('x-request-id')).toBe('prototype-req-01');
    expect(response.headers.get('x-business-process-id')).toBe('prototype-req-01');
  });

  test('independent prototype instances do not share data', async () => {
    const first = await startPrototype();
    const second = await startPrototype();

    await first.remove('/api/tasks/1');
    await first.send('POST', '/api/tasks', { title: 'Only in the first instance' });

    const firstList = await (await first.get('/api/tasks')).json();
    const secondList = await (await second.get('/api/tasks')).json();

    expect(firstList).toHaveLength(3);
    expect(secondList.map((task) => task.id)).toEqual([3, 2, 1]);
  });

  test('handles parallel writes without losing or duplicating IDs', async () => {
    const api = await startPrototype();

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        api.send('POST', '/api/tasks', { title: `Task ${index}` }),
      ),
    );
    const ids = (await Promise.all(responses.map((response) => response.json()))).map(
      (task) => task.id,
    );

    expect(new Set(ids).size).toBe(20);
    expect(Math.min(...ids)).toBe(4);
    expect(Math.max(...ids)).toBe(23);
  });
});

describe('Static seed data', () => {
  test('is deeply frozen and not changed by API calls', async () => {
    const snapshot = JSON.stringify(STATIC_TASKS);
    const api = await startPrototype();

    await api.remove('/api/tasks/1');
    await api.send('PATCH', '/api/tasks/2', { title: 'Changed', status: 'done', deadline: null });
    await api.send('POST', '/api/tasks', { title: 'Extra' });

    expect(Object.isFrozen(STATIC_TASKS)).toBe(true);
    STATIC_TASKS.forEach((task) => expect(Object.isFrozen(task)).toBe(true));
    expect(JSON.stringify(STATIC_TASKS)).toBe(snapshot);
  });
});
