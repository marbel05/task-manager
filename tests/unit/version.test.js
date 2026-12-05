import { describe, expect, test } from '@jest/globals';
import { resolveVersion } from '../../src/config/version.js';

const missing = () => {
  throw new Error('ENOENT');
};

describe('resolveVersion', () => {
  test('prefers the SHA baked into the image over a stale environment variable', () => {
    expect(resolveVersion({ APP_VERSION: 'stale' }, () => 'abc123\n')).toBe('abc123');
  });

  test('falls back to APP_VERSION when no file exists', () => {
    expect(resolveVersion({ APP_VERSION: 'from-env' }, missing)).toBe('from-env');
  });

  test('ignores the placeholder written by local image builds', () => {
    expect(resolveVersion({ APP_VERSION: 'from-env' }, () => 'development\n')).toBe('from-env');
  });

  test('defaults to development', () => {
    expect(resolveVersion({}, missing)).toBe('development');
  });
});
