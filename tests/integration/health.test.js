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
