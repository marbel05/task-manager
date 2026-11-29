import { describe, expect, test } from '@jest/globals';
import { ValidationError } from '../../src/errors/app-errors.js';
import {
  isValidDeadline,
  validateCreateTask,
  validateStatusFilter,
  validateTaskId,
  validateUpdateTask,
} from '../../src/validation/task.validation.js';

describe('isValidDeadline', () => {
  test.each([
    '2026-12-31',
    '2028-02-29',
    '2026-12-31T18:30',
    '2026-12-31T18:30:15',
    '2026-12-31T18:30:15.123Z',
    '2026-12-31T18:30:00+02:00',
  ])('accepts %s', (value) => {
    expect(isValidDeadline(value)).toBe(true);
  });

  test.each([
    '',
    'tomorrow',
    '2026-02-30',
    '2027-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026-12-31T24:00',
    '2026-12-31T23:60',
    '2026-12-31T23:59:60',
    '31-12-2026',
    '2026-12-31 18:30',
  ])('rejects "%s"', (value) => {
    expect(isValidDeadline(value)).toBe(false);
  });
});

describe('validateTaskId', () => {
  test('returns a positive integer', () => {
    expect(validateTaskId('42')).toBe(42);
  });

  test.each(['abc', '0', '-5', '1.5', '', '9007199254740993'])('rejects "%s"', (value) => {
    expect(() => validateTaskId(value)).toThrow(new ValidationError('Invalid task ID'));
  });
});

describe('validateStatusFilter', () => {
  test('allows no filter and known statuses', () => {
    expect(validateStatusFilter(undefined)).toBeUndefined();
    expect(validateStatusFilter('done')).toBe('done');
  });

  test.each(['', 'unknown', ['todo'], { status: 'todo' }, 1])('rejects %j', (value) => {
    expect(() => validateStatusFilter(value)).toThrow('Invalid task status');
  });
});

describe('validateCreateTask', () => {
  test('normalizes a minimal task', () => {
    expect(validateCreateTask({ title: '  Task  ' })).toEqual({
      title: 'Task',
      description: '',
      status: 'todo',
      deadline: null,
    });
  });

  test('keeps valid optional values', () => {
    expect(
      validateCreateTask({
        title: 'Task',
        description: ' Text ',
        status: 'done',
        deadline: '2026-12-31',
      }),
    ).toEqual({ title: 'Task', description: 'Text', status: 'done', deadline: '2026-12-31' });
  });

  test.each([undefined, null, 'text', [], {}, { title: 5 }, { title: '  ' }])(
    'requires a title for %j',
    (body) => {
      expect(() => validateCreateTask(body)).toThrow('Task title is required');
    },
  );

  test('applies the same deadline rules as update', () => {
    expect(() => validateCreateTask({ title: 'T', deadline: 1 })).toThrow(
      'Deadline must be a string or null',
    );
    expect(() => validateCreateTask({ title: 'T', deadline: 'x' })).toThrow(
      'Deadline must be a valid ISO 8601 date',
    );
  });
});

describe('validateUpdateTask', () => {
  test('returns only supplied supported fields', () => {
    expect(validateUpdateTask({ status: 'done', unknown: 1, deadline: null })).toEqual({
      status: 'done',
      deadline: null,
    });
  });

  test.each([undefined, null, [], {}])('rejects an empty body %j', (body) => {
    expect(() => validateUpdateTask(body)).toThrow('At least one field is required');
  });

  test('rejects a body with unknown fields only', () => {
    expect(() => validateUpdateTask({ unknown: 1 })).toThrow(
      'At least one supported field is required',
    );
  });

  test('does not treat inherited properties as supplied fields', () => {
    expect(() => validateUpdateTask(JSON.parse('{"__proto__": {"title": "x"}}'))).toThrow(
      'At least one supported field is required',
    );
  });
});
