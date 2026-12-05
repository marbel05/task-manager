import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

describe('CI/CD access boundaries', () => {
  test('CI workflow has no deployment or hosted-database secrets', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).not.toMatch(/secrets\.(FLY|DATABASE|CLOUDFLARE|ORIGIN)/);
    expect(ci).not.toMatch(/\bssh\b/i);
    expect(ci).toContain('quality / required');
  });

  test('CI checks every required category', () => {
    const ci = read('.github/workflows/ci.yml');
    for (const step of [
      'format:check',
      'npm run lint',
      'npm run build',
      'test:unit',
      'test:integration',
      'check-conventional-commit',
    ]) {
      expect(ci).toContain(step);
    }
  });

  test('database operations workflow never receives DATABASE_URL or uses SSH', () => {
    const ops = read('.github/workflows/db-operations.yml');
    expect(ops).not.toMatch(/DATABASE_URL/);
    expect(ops).not.toMatch(/\bssh\b/i);
    expect(ops).toContain('run-db-operation.sh');
  });

  test('deploy and operation scripts do not use SSH or a direct database client', () => {
    for (const file of ['scripts/deploy-blue-green.sh', 'scripts/run-db-operation.sh']) {
      const script = read(file);
      expect(script).not.toMatch(/flyctl ssh|\bssh\b|\bpsql\b/);
    }
  });

  test('container start runs structural migrations only', () => {
    const database = read('src/config/database.js');
    expect(database).not.toMatch(/runDataMigrations|create-indexes|seed/);
  });
});
