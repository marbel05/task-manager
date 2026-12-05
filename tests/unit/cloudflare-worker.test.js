import { jest } from '@jest/globals';
import worker from '../../deploy/cloudflare/worker.js';

describe('Cloudflare blue-green router', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  test('returns 503 until the active origin and origin token are configured', async () => {
    const response = await worker.fetch(new Request('https://router.example/health'), {});
    expect(response.status).toBe(503);
  });

  test('rejects non-HTTPS or non-Render origins', async () => {
    const response = await worker.fetch(new Request('https://router.example/health'), {
      ACTIVE_ORIGIN: 'http://localhost:3000',
      ORIGIN_AUTH_TOKEN: 'test-token',
    });
    expect(response.status).toBe(503);
  });

  test('forwards path and query to the active slot with origin authentication', async () => {
    const upstreamResponse = new Response('ok', { status: 200 });
    globalThis.fetch = jest.fn().mockResolvedValue(upstreamResponse);

    const response = await worker.fetch(
      new Request('https://router.example/api/tasks?status=todo'),
      {
        ACTIVE_ORIGIN: 'https://task-manager-staging-blue.onrender.com',
        ORIGIN_AUTH_TOKEN: 'test-token',
      },
    );

    expect(response.status).toBe(200);
    const [upstreamRequest] = globalThis.fetch.mock.calls[0];
    expect(upstreamRequest.url).toBe(
      'https://task-manager-staging-blue.onrender.com/api/tasks?status=todo',
    );
    expect(upstreamRequest.headers.get('X-Origin-Token')).toBe('test-token');
  });
});
