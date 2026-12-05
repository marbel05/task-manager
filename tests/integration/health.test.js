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

describe('GET /health', () => {
  test('returns 200 and application status', async () => {
    const response = await request(context.app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'ok',
      application: 'Task Manager',
    });
  });
});

describe('GET /version', () => {
  test('returns the configured deployed revision', async () => {
    const response = await request(context.app).get('/version');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ version: 'development', sha: 'development' });
  });

  test('returns the exact configured release SHA', async () => {
    const releaseSha = '0123456789abcdef0123456789abcdef01234567';
    const releaseContext = createTestContext({ version: releaseSha });
    try {
      const response = await request(releaseContext.app).get('/version');
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ version: releaseSha, sha: releaseSha });
    } finally {
      releaseContext.close();
    }
  });
});

describe('origin authentication', () => {
  test('protects API routes while leaving health and version probes public', async () => {
    const previous = process.env.ORIGIN_AUTH_TOKEN;
    process.env.ORIGIN_AUTH_TOKEN = 'test-origin-token';
    try {
      expect((await request(context.app).get('/api/tasks')).status).toBe(404);
      expect(
        (await request(context.app).get('/api/tasks').set('X-Origin-Token', 'test-origin-token'))
          .status,
      ).toBe(200);
      expect((await request(context.app).get('/health')).status).toBe(200);
      expect((await request(context.app).get('/version')).status).toBe(200);
    } finally {
      if (previous === undefined) {
        delete process.env.ORIGIN_AUTH_TOKEN;
      } else {
        process.env.ORIGIN_AUTH_TOKEN = previous;
      }
    }
  });
});

describe('database readiness', () => {
  test('returns 503 when the database health check fails', async () => {
    const unavailable = createTestContext({
      healthCheck: () => {
        throw new Error('database unavailable');
      },
    });
    try {
      const response = await request(unavailable.app).get('/health');
      expect(response.status).toBe(503);
      expect(response.body).toEqual({ status: 'error', application: 'Task Manager' });
    } finally {
      unavailable.close();
    }
  });
});
