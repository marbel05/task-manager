import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import {
  DEFAULT_DATABASE_PATH,
  createDatabase,
  verifyDatabase,
} from '../../src/config/database.js';

let directory;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-manager-db-'));
});

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('createDatabase', () => {
  test('creates the tasks schema with the documented columns and constraints', () => {
    const db = createDatabase(':memory:');
    const columns = db.prepare('PRAGMA table_info(tasks)').all();

    expect(columns.map((column) => [column.name, column.type, column.notnull, column.pk])).toEqual([
      ['id', 'INTEGER', 0, 1],
      ['title', 'TEXT', 1, 0],
      ['description', 'TEXT', 1, 0],
      ['status', 'TEXT', 1, 0],
      ['deadline', 'TEXT', 0, 0],
      ['created_at', 'TEXT', 1, 0],
      ['updated_at', 'TEXT', 1, 0],
    ]);
    expect(db.prepare('PRAGMA foreign_key_list(tasks)').all()).toEqual([]);
    expect(db.prepare('PRAGMA index_list(tasks)').all()).toEqual([]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(() => db.prepare("INSERT INTO tasks (title, status) VALUES ('t', 'bad')").run()).toThrow(
      /CHECK constraint failed/,
    );

    db.close();
  });

  test('is idempotent: opening an existing database keeps its data', () => {
    const file = path.join(directory, 'tasks.db');
    const first = createDatabase(file);

    first.prepare("INSERT INTO tasks (title) VALUES ('Kept')").run();
    first.close();

    const second = createDatabase(file);

    expect(second.prepare('SELECT title FROM tasks').all()).toEqual([{ title: 'Kept' }]);
    second.close();
  });

  test('creates the idempotency table and scoped key indexes', () => {
    const db = createDatabase(':memory:');
    const columns = db.prepare('PRAGMA table_info(idempotency_records)').all();
    const indexes = db.prepare('PRAGMA index_list(idempotency_records)').all();

    expect(columns.map((column) => column.name)).toEqual([
      'id',
      'user_id',
      'idempotency_key',
      'request_hash',
      'response_json',
      'task_id',
      'created_at',
    ]);
    expect(indexes.some((index) => index.unique === 1)).toBe(true);
    expect(indexes.map((index) => index.name)).toEqual(
      expect.arrayContaining([
        'idx_idempotency_records_created_at',
        'idx_idempotency_records_task_id',
      ]),
    );
    db.close();
  });

  test('adds the idempotency schema to an existing tasks-only database', () => {
    const file = path.join(directory, 'legacy.db');
    const legacy = new Database(file);
    legacy.exec(`
      CREATE TABLE tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done')),
        deadline TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    legacy.prepare('INSERT INTO tasks (title) VALUES (?)').run('Existing task');
    legacy.close();

    const upgraded = createDatabase(file);
    expect(upgraded.prepare('SELECT title FROM tasks').get()).toEqual({ title: 'Existing task' });
    expect(upgraded.prepare('PRAGMA table_info(idempotency_records)').all()).toHaveLength(7);
    upgraded.close();
  });

  test('creates the parent directory of a file database', () => {
    const file = path.join(directory, 'a', 'b', 'tasks.db');
    const db = createDatabase(file);

    expect(fs.existsSync(file)).toBe(true);
    db.close();
  });

  test('does not touch the file system for an in-memory database', () => {
    const before = fs.existsSync(path.dirname(DEFAULT_DATABASE_PATH));

    createDatabase(':memory:').close();

    expect(fs.existsSync(path.dirname(DEFAULT_DATABASE_PATH))).toBe(before);
  });

  test('fails when the database cannot be opened', () => {
    expect(() => createDatabase(directory)).toThrow();
  });

  test('has no side effects on import: the default database path is only a constant', () => {
    expect(DEFAULT_DATABASE_PATH).toBe(path.resolve('data', 'tasks.db'));
  });
});

describe('verifyDatabase', () => {
  test('passes for a working database', () => {
    const db = createDatabase(':memory:');

    expect(() => verifyDatabase(db)).not.toThrow();
    db.close();
  });

  test('fails for a closed database', () => {
    const db = createDatabase(':memory:');

    db.close();

    expect(() => verifyDatabase(db)).toThrow();
  });

  test('fails when SELECT 1 returns an unexpected result', () => {
    const fakeDatabase = { prepare: () => ({ get: () => ({ ok: 0 }) }) };

    expect(() => verifyDatabase(fakeDatabase)).toThrow(
      'Database check returned an unexpected result',
    );
  });
});
