import { describe, expect, test } from '@jest/globals';

import { createInMemoryTaskRepository } from '../../src/prototypes/in-memory-task-repository.js';

function createTasks(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    title: `Task ${index + 1}`,
    description: '',
    status: index % 2 === 0 ? 'todo' : 'done',
    deadline: null,
    created_at: '2026-01-01 10:00:00',
    updated_at: '2026-01-01 10:00:00',
  }));
}

describe('In-memory task repository pagination', () => {
  test('returns at most 50 tasks by default', () => {
    const repository = createInMemoryTaskRepository({
      initialTasks: createTasks(75),
    });

    const result = repository.findAll();

    expect(result).toHaveLength(50);
    expect(result[0].id).toBe(75);
    expect(result[49].id).toBe(26);
  });

  test('respects a custom limit', () => {
    const repository = createInMemoryTaskRepository({
      initialTasks: createTasks(10),
    });

    const result = repository.findAll(undefined, { limit: 3 });

    expect(result).toHaveLength(3);
    expect(result.map((task) => task.id)).toEqual([10, 9, 8]);
  });

  test('respects offset', () => {
    const repository = createInMemoryTaskRepository({
      initialTasks: createTasks(10),
    });

    const result = repository.findAll(undefined, {
      limit: 3,
      offset: 2,
    });

    expect(result.map((task) => task.id)).toEqual([8, 7, 6]);
  });

  test('applies status filtering before pagination', () => {
    const repository = createInMemoryTaskRepository({
      initialTasks: createTasks(10),
    });

    const result = repository.findAll('todo', {
      limit: 2,
      offset: 1,
    });

    expect(result.map((task) => task.id)).toEqual([7, 5]);
    expect(result.every((task) => task.status === 'todo')).toBe(true);
  });

  test('returns an empty array when offset exceeds the result count', () => {
    const repository = createInMemoryTaskRepository({
      initialTasks: createTasks(5),
    });

    expect(repository.findAll(undefined, { limit: 10, offset: 10 })).toEqual([]);
  });
});
