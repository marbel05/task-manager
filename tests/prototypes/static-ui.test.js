import { afterEach, describe, expect, test } from '@jest/globals';
import { createStaticApp } from '../../src/prototypes/static-app.js';

const servers = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    });
  }
});

async function start() {
  const server = createStaticApp().listen(0, '127.0.0.1');

  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));

  return `http://127.0.0.1:${server.address().port}`;
}

describe('static prototype browser UI', () => {
  test('serves the HTML page at / with the basics Lighthouse checks', async () => {
    const base = await start();
    const response = await fetch(`${base}/`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/text\/html/);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('<title>Task Manager</title>');
    expect(html).toContain('name="description"');
  });

  test('keeps the JSON API and JSON 404s next to the page', async () => {
    const base = await start();

    expect((await fetch(`${base}/api/tasks`)).status).toBe(200);

    const missing = await fetch(`${base}/missing`);

    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'Route not found' });
  });
});
