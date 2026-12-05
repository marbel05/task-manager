import {
  runDataMigrations,
  runMigrationSet,
  runStructuralMigrations,
} from '../../src/config/migrate.js';

function createFakePool() {
  const ledgers = new Map();
  const pool = {
    ledgers,
    async connect() {
      let transaction = null;
      return {
        async query(sql, params = []) {
          const statement = sql.trim();
          if (statement === 'BEGIN') {
            transaction = new Map([...ledgers].map(([name, rows]) => [name, new Map(rows)]));
            return { rowCount: null, rows: [] };
          }
          if (statement === 'COMMIT') {
            ledgers.clear();
            for (const [name, rows] of transaction ?? []) {
              ledgers.set(name, rows);
            }
            transaction = null;
            return { rowCount: null, rows: [] };
          }
          if (statement === 'ROLLBACK') {
            transaction = null;
            return { rowCount: null, rows: [] };
          }
          if (statement.startsWith('SELECT pg_advisory_xact_lock')) {
            return { rows: [] };
          }
          const create = statement.match(
            /CREATE TABLE IF NOT EXISTS (schema_migrations|data_migrations)/,
          );
          if (create) {
            if (!transaction.has(create[1])) {
              transaction.set(create[1], new Map());
            }
            return { rows: [] };
          }
          if (statement.startsWith('ALTER TABLE')) {
            return { rows: [] };
          }
          const select = statement.match(/SELECT checksum FROM (\w+) WHERE version = \$1/);
          if (select) {
            const row = transaction.get(select[1])?.get(params[0]);
            return { rowCount: row ? 1 : 0, rows: row ? [{ checksum: row.checksum }] : [] };
          }
          const insert = statement.match(/INSERT INTO (\w+)\(version, checksum\)/);
          if (insert) {
            transaction.get(insert[1]).set(params[0], { checksum: params[1] });
            return { rowCount: 1, rows: [] };
          }
          const update = statement.match(/UPDATE (\w+) SET checksum = \$1 WHERE version = \$2/);
          if (update) {
            transaction.get(update[1]).get(params[1]).checksum = params[0];
            return { rowCount: 1, rows: [] };
          }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };
  return pool;
}

describe('PostgreSQL migration sets', () => {
  test('startup structural migrations never execute data migrations', async () => {
    const pool = createFakePool();
    await runStructuralMigrations(pool);
    expect([...pool.ledgers.keys()]).toEqual(['schema_migrations']);
    expect([...pool.ledgers.get('schema_migrations').keys()]).toEqual(['001-core']);
  });

  test('data migrations have a separate ledger and are idempotent', async () => {
    const pool = createFakePool();
    expect(await runDataMigrations(pool)).toEqual(['001-data-normalization']);
    expect(await runDataMigrations(pool)).toEqual([]);
    expect([...pool.ledgers.keys()]).toEqual(['data_migrations']);
  });

  test('rejects unknown migration classes', async () => {
    await expect(runMigrationSet(createFakePool(), 'all')).rejects.toThrow(
      'Unknown migration kind: all',
    );
  });
});
