import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from '@jest/globals';

// The probe runs in a clean Node.js process (not inside Jest), imports a module and prints
// which better-sqlite3 files were loaded. CommonJS dependencies imported from ESM end up in
// `require.cache`, so the list is empty only if the native driver was never loaded.
const probe = `
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

await import(process.argv[1]);

const loaded = Object.keys(require.cache).filter((file) => /better-sqlite3|better_sqlite3/.test(file));

process.stdout.write(JSON.stringify(loaded));
`;

function loadedSqliteFiles(relativePath) {
  const target = pathToFileURL(path.resolve(relativePath)).href;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', probe, target], {
    encoding: 'utf8',
  });

  return JSON.parse(output);
}

describe('Static prototype does not load better-sqlite3', () => {
  test('control: the probe detects better-sqlite3 when the real database module is imported', () => {
    expect(loadedSqliteFiles('src/config/database.js').length).toBeGreaterThan(0);
  });

  test.each([
    'src/prototypes/static-app.js',
    'src/prototypes/in-memory-task-repository.js',
    'src/prototypes/static-tasks.js',
  ])('%s', (file) => {
    expect(loadedSqliteFiles(file)).toEqual([]);
  });

  test('the main application graph (container) does not load it either until a database is created', () => {
    expect(loadedSqliteFiles('src/container.js')).toEqual([]);
  });
});
