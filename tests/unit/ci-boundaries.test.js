import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

describe('CI/CD access boundaries', () => {
  test('CI workflow has no deployment or hosted-database secrets', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).not.toMatch(/secrets\.(RENDER|DATABASE|CLOUDFLARE|ORIGIN)/);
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

  test('only the CD workflow receives the hosted DATABASE_URL, and none uses SSH', () => {
    const dir = path.join(root, '.github/workflows');
    for (const file of readdirSync(dir)) {
      const text = readFileSync(path.join(dir, file), 'utf8');
      expect(text).not.toMatch(/\bssh\b/i);
      if (file !== 'cd.yml') {
        expect(text).not.toMatch(/secrets\.DATABASE_URL/);
      }
    }
    expect(readdirSync(dir)).not.toContain('db-operations.yml');
  });

  test('deploy scripts do not use SSH or a direct database client', () => {
    for (const file of [
      'scripts/deploy-blue-green.sh',
      'scripts/rollback.sh',
      'scripts/lib/render.sh',
    ]) {
      const script = read(file);
      expect(script).not.toMatch(/\bssh\b|\bpsql\b/);
    }
  });

  test('container start runs structural migrations only', () => {
    const database = read('src/config/database.js');
    expect(database).not.toMatch(/runDataMigrations|create-indexes|seed/);
  });
});
