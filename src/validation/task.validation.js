import { ValidationError } from '../errors/app-errors.js';

export const TASK_STATUSES = Object.freeze(['todo', 'in_progress', 'done']);

const DEADLINE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.hasOwn(object, key);
}

function isValidStatus(status) {
  return typeof status === 'string' && TASK_STATUSES.includes(status);
}

/**
 * Accepts ISO 8601 dates (`2026-12-31`) and date-times
 * (`2026-12-31T18:30`, `2026-12-31T18:30:00Z`, `2026-12-31T18:30:00+02:00`).
 */
export function isValidDeadline(value) {
  const match = DEADLINE_PATTERN.exec(value);

  if (!match) {
    return false;
  }

  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const calendarDate = new Date(Date.UTC(year, month - 1, day));

  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    return false;
  }

  const hour = match[4] === undefined ? 0 : Number(match[4]);
  const minute = match[5] === undefined ? 0 : Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);

  return hour <= 23 && minute <= 59 && second <= 59;
}

function validateDeadline(deadline) {
  if (deadline === null) {
    return null;
  }

  if (typeof deadline !== 'string') {
    throw new ValidationError('Deadline must be a string or null');
  }

  if (!isValidDeadline(deadline)) {
    throw new ValidationError('Deadline must be a valid ISO 8601 date');
  }

  return deadline;
}

export function validateTaskId(value) {
  const id = Number(value);

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new ValidationError('Invalid task ID');
  }

  return id;
}

export function validateStatusFilter(status) {
  if (status !== undefined && !isValidStatus(status)) {
    throw new ValidationError('Invalid task status');
  }

  return status;
}

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

function parsePageNumber(value, name, min, max) {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) {
    throw new ValidationError(`Invalid ${name}`);
  }
  const number = Number(value);
  if (number < min || number > max) {
    throw new ValidationError(`Invalid ${name}`);
  }
  return number;
}

export function validatePagination(query = {}) {
  return {
    limit: parsePageNumber(query.limit, 'limit', 1, MAX_PAGE_LIMIT) ?? DEFAULT_PAGE_LIMIT,
    offset: parsePageNumber(query.offset, 'offset', 0, Number.MAX_SAFE_INTEGER) ?? 0,
  };
}

export function validateCreateTask(data) {
  if (!isObject(data) || typeof data.title !== 'string' || !data.title.trim()) {
    throw new ValidationError('Task title is required');
  }

  const status = data.status ?? 'todo';

  if (!isValidStatus(status)) {
    throw new ValidationError('Invalid task status');
  }

  if (data.description !== undefined && typeof data.description !== 'string') {
    throw new ValidationError('Description must be a string');
  }

  return {
    title: data.title.trim(),
    description: data.description === undefined ? '' : data.description.trim(),
    status,
    deadline: validateDeadline(data.deadline ?? null),
  };
}

export function validateUpdateTask(data) {
  if (!isObject(data) || Object.keys(data).length === 0) {
    throw new ValidationError('At least one field is required');
  }

  const fields = {};

  if (hasOwn(data, 'title')) {
    if (typeof data.title !== 'string' || !data.title.trim()) {
      throw new ValidationError('Task title cannot be empty');
    }

    fields.title = data.title.trim();
  }

  if (hasOwn(data, 'status')) {
    if (!isValidStatus(data.status)) {
      throw new ValidationError('Invalid task status');
    }

    fields.status = data.status;
  }

  if (hasOwn(data, 'description')) {
    if (typeof data.description !== 'string') {
      throw new ValidationError('Description must be a string');
    }

    fields.description = data.description.trim();
  }

  if (hasOwn(data, 'deadline')) {
    fields.deadline = validateDeadline(data.deadline);
  }

  if (Object.keys(fields).length === 0) {
    throw new ValidationError('At least one supported field is required');
  }

  return fields;
}
