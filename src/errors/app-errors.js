export class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = new.target.name;
    this.status = status;
    this.code = code;
  }
}
export class ValidationError extends AppError {
  constructor(message) {
    super(message, { status: 400, code: 'VALIDATION_ERROR' });
  }
}
export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, { status: 404, code: 'NOT_FOUND' });
  }
}
export class IdempotencyConflictError extends AppError {
  constructor() {
    super('Idempotency key was already used with a different request', {
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
    });
  }
}
export class DatabaseError extends AppError {
  constructor(message = 'Database error', { cause } = {}) {
    super(message, { status: 500, code: 'DATABASE_ERROR', cause });
  }
}
export class DatabaseBusyError extends AppError {
  constructor({ cause } = {}) {
    super('Database is busy', { status: 503, code: 'DATABASE_BUSY', cause });
  }
}
