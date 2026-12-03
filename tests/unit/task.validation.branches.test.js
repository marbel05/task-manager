import { describe, expect, test } from '@jest/globals';
import { ValidationError } from '../../src/errors/app-errors.js';
import {
  TASK_STATUSES,
  isValidDeadline,
  validateCreateTask,
  validateStatusFilter,
  validateTaskId,
  validateUpdateTask,
} from '../../src/validation/task.validation.js';

/**
 * Asserts the exact error contract (class, HTTP status, code and message),
 * not just the message text, so a wrong error class or status is also caught.
 */
function expectValidationError(action, message) {
  let thrown;

  try {
    action();
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(ValidationError);
  expect(thrown.status).toBe(400);
  expect(thrown.code).toBe('VALIDATION_ERROR');
  expect(thrown.message).toBe(message);
}

describe('TASK_STATUSES', () => {
  test('lists exactly the supported statuses and is immutable', () => {
    expect(TASK_STATUSES).toEqual(['todo', 'in_progress', 'done']);
    expect(Object.isFrozen(TASK_STATUSES)).toBe(true);
  });
});

describe('isValidDeadline: boundaries', () => {
  test.each([
    '2026-01-01',
    '2026-12-31',
    '2026-04-30',
    '2000-02-29',
    '2024-02-29',
    '2026-12-31T00:00',
    '2026-12-31T23:59',
    '2026-12-31T23:59:59',
    '2026-12-31T18:30Z',
    '2026-12-31T18:30:15.1Z',
    '2026-12-31T18:30:15.12Z',
    '2026-12-31T18:30-05:00',
  ])('accepts the boundary value %s', (value) => {
    expect(isValidDeadline(value)).toBe(true);
  });

  test.each([
    '1900-02-29',
    '2100-02-29',
    '2026-02-29',
    '2026-04-31',
    '2026-06-31',
    '2026-01-32',
    '2026-12-00',
    '2026-12-31T18',
    '2026-12-31T25:00',
    '2026-12-31T18:60',
    '2026-12-31T18:30:15.1234',
    '2026-12-31T18:30:15.Z',
    '2026-12-31T18:30+0200',
    ' 2026-12-31',
    '2026-12-31 ',
    '2026-12-31T',
    '2026-1-31',
    '026-12-31',
    '20261231',
  ])('rejects the boundary value "%s"', (value) => {
    expect(isValidDeadline(value)).toBe(false);
  });

  test('rejects calendar years below 100 (guards the JavaScript two-digit-year mapping)', () => {
    // Date.UTC maps 0..99 to 1900..1999, so the year round-trip check must reject them.
    expect(isValidDeadline('0050-01-01')).toBe(false);
    expect(isValidDeadline('0100-01-01')).toBe(true);
  });

  test.each([null, undefined, 20261231, true, {}])('rejects the non-string value %j', (value) => {
    expect(isValidDeadline(value)).toBe(false);
  });
});

describe('validateTaskId: boundaries', () => {
  test('accepts the smallest and largest safe positive integers', () => {
    expect(validateTaskId('1')).toBe(1);
    expect(validateTaskId('9007199254740991')).toBe(9007199254740991);
  });

  test('accepts a numeric id as well as a string', () => {
    expect(validateTaskId(7)).toBe(7);
  });

  test.each(['9007199254740992', '-1', '0', ' ', 'Infinity', 'NaN', null, undefined])(
    'rejects %j with the exact error contract',
    (value) => {
      expectValidationError(() => validateTaskId(value), 'Invalid task ID');
    },
  );
});

describe('validateStatusFilter: every status and invalid types', () => {
  test.each(['todo', 'in_progress', 'done'])('returns the known status %s unchanged', (status) => {
    expect(validateStatusFilter(status)).toBe(status);
  });

  test.each([null, 'DONE', ' done', 'in progress', true])(
    'rejects %j with the exact error contract',
    (value) => {
      expectValidationError(() => validateStatusFilter(value), 'Invalid task status');
    },
  );
});

describe('validateCreateTask: branches', () => {
  test.each(['todo', 'in_progress', 'done'])('keeps the supplied status %s', (status) => {
    expect(validateCreateTask({ title: 'T', status }).status).toBe(status);
  });

  test('falls back to todo for an omitted or null status', () => {
    expect(validateCreateTask({ title: 'T', status: undefined }).status).toBe('todo');
    expect(validateCreateTask({ title: 'T', status: null }).status).toBe('todo');
  });

  test.each(['unknown', '', 'DONE', 5, true, [], {}])('rejects the invalid status %j', (status) => {
    expectValidationError(() => validateCreateTask({ title: 'T', status }), 'Invalid task status');
  });

  test.each([null, 5, true, [], {}])('rejects the non-string description %j', (description) => {
    expectValidationError(
      () => validateCreateTask({ title: 'T', description }),
      'Description must be a string',
    );
  });

  test('accepts an empty description and trims a whitespace-only one to empty', () => {
    expect(validateCreateTask({ title: 'T', description: '' }).description).toBe('');
    expect(validateCreateTask({ title: 'T', description: ' \t\n ' }).description).toBe('');
  });

  test('trims title and description but keeps inner whitespace', () => {
    expect(validateCreateTask({ title: '\t a  b \n', description: ' x  y ' })).toEqual({
      title: 'a  b',
      description: 'x  y',
      status: 'todo',
      deadline: null,
    });
  });

  test('uses null for omitted or explicit null deadline and keeps a valid one verbatim', () => {
    expect(validateCreateTask({ title: 'T' }).deadline).toBeNull();
    expect(validateCreateTask({ title: 'T', deadline: undefined }).deadline).toBeNull();
    expect(validateCreateTask({ title: 'T', deadline: null }).deadline).toBeNull();
    expect(validateCreateTask({ title: 'T', deadline: '2026-12-31T18:30:00+02:00' }).deadline).toBe(
      '2026-12-31T18:30:00+02:00',
    );
  });

  test('treats an empty-string deadline as invalid, not as "no deadline"', () => {
    expectValidationError(
      () => validateCreateTask({ title: 'T', deadline: '' }),
      'Deadline must be a valid ISO 8601 date',
    );
  });

  test('returns exactly the four known fields and ignores unknown ones', () => {
    const result = validateCreateTask({ title: 'T', id: 99, extra: true });

    expect(Object.keys(result).sort()).toEqual(['deadline', 'description', 'status', 'title']);
  });

  test('does not mutate the input object', () => {
    const input = { title: ' T ', description: ' D ' };

    validateCreateTask(input);

    expect(input).toEqual({ title: ' T ', description: ' D ' });
  });

  test('reports the title error before any other error', () => {
    expectValidationError(
      () => validateCreateTask({ status: 'bad', description: 5, deadline: 'x' }),
      'Task title is required',
    );
  });

  test('reports the status error before description and deadline errors', () => {
    expectValidationError(
      () => validateCreateTask({ title: 'T', status: 'bad', description: 5, deadline: 'x' }),
      'Invalid task status',
    );
  });

  test('reports the description error before the deadline error', () => {
    expectValidationError(
      () => validateCreateTask({ title: 'T', description: 5, deadline: 'x' }),
      'Description must be a string',
    );
  });

  test('uses the exact error contract for a missing title', () => {
    expectValidationError(() => validateCreateTask({ title: '   ' }), 'Task title is required');
  });
});

describe('validateUpdateTask: branches', () => {
  test.each([5, null, undefined, true, [], {}, '', '   ', '\t\n'])(
    'rejects the title %j',
    (title) => {
      expectValidationError(() => validateUpdateTask({ title }), 'Task title cannot be empty');
    },
  );

  test('returns only the trimmed title when only the title is supplied', () => {
    expect(validateUpdateTask({ title: '  New title ' })).toEqual({ title: 'New title' });
  });

  test.each(['todo', 'in_progress', 'done'])('accepts the status %s', (status) => {
    expect(validateUpdateTask({ status })).toEqual({ status });
  });

  test.each(['unknown', '', 'DONE', 5, null, undefined, []])(
    'rejects the status %j (a present key is always validated)',
    (status) => {
      expectValidationError(() => validateUpdateTask({ status }), 'Invalid task status');
    },
  );

  test('returns only the trimmed description when only the description is supplied', () => {
    expect(validateUpdateTask({ description: '  text ' })).toEqual({ description: 'text' });
  });

  test('allows clearing the description with an empty or whitespace-only string', () => {
    expect(validateUpdateTask({ description: '' })).toEqual({ description: '' });
    expect(validateUpdateTask({ description: '   ' })).toEqual({ description: '' });
  });

  test.each([5, null, undefined, true, [], {}])('rejects the description %j', (description) => {
    expectValidationError(
      () => validateUpdateTask({ description }),
      'Description must be a string',
    );
  });

  test('accepts a valid deadline verbatim and null to clear it', () => {
    expect(validateUpdateTask({ deadline: '2026-12-31' })).toEqual({ deadline: '2026-12-31' });
    expect(validateUpdateTask({ deadline: null })).toEqual({ deadline: null });
  });

  test.each([1, undefined, true, [], {}])('rejects the non-string deadline %j', (deadline) => {
    expectValidationError(
      () => validateUpdateTask({ deadline }),
      'Deadline must be a string or null',
    );
  });

  test.each(['', 'tomorrow', '2026-02-30', '2026-12-31T24:00'])(
    'rejects the malformed deadline "%s"',
    (deadline) => {
      expectValidationError(
        () => validateUpdateTask({ deadline }),
        'Deadline must be a valid ISO 8601 date',
      );
    },
  );

  test('normalizes every supported field at once and drops unknown ones', () => {
    expect(
      validateUpdateTask({
        title: ' T ',
        description: ' D ',
        status: 'in_progress',
        deadline: '2026-12-31',
        id: 5,
        created_at: 'x',
      }),
    ).toEqual({ title: 'T', description: 'D', status: 'in_progress', deadline: '2026-12-31' });
  });

  test.each([['abc'], 'abc', 5, true, ['title']])(
    'rejects the non-object body %j as empty',
    (body) => {
      expectValidationError(() => validateUpdateTask(body), 'At least one field is required');
    },
  );

  test('reports the title error before status, description and deadline errors', () => {
    expectValidationError(
      () => validateUpdateTask({ deadline: 'x', description: 5, status: 'bad', title: '' }),
      'Task title cannot be empty',
    );
  });

  test('reports the status error before description and deadline errors', () => {
    expectValidationError(
      () => validateUpdateTask({ deadline: 'x', description: 5, status: 'bad' }),
      'Invalid task status',
    );
  });

  test('reports the description error before the deadline error', () => {
    expectValidationError(
      () => validateUpdateTask({ deadline: 'x', description: 5 }),
      'Description must be a string',
    );
  });

  test('reads own properties of an object without a prototype', () => {
    const body = Object.create(null);
    body.title = ' T ';

    expect(validateUpdateTask(body)).toEqual({ title: 'T' });
  });

  test('does not mutate the input object', () => {
    const input = { title: ' T ', unknown: 1 };

    validateUpdateTask(input);

    expect(input).toEqual({ title: ' T ', unknown: 1 });
  });

  test('uses the exact error contract for an unsupported-only body', () => {
    expectValidationError(
      () => validateUpdateTask({ unknown: 1 }),
      'At least one supported field is required',
    );
  });
});
