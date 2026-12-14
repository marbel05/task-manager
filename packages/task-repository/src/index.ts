export type TaskStatus = 'todo' | 'in_progress' | 'done';

export interface TaskRecord {
  id: number;
  title: string;
  description: string;
  status: TaskStatus;
  deadline: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskInput {
  title: string;
  description?: string;
  status?: TaskStatus;
  deadline?: string | null;
}

export interface TaskUpdate {
  title?: string;
  description?: string;
  status?: TaskStatus;
  deadline?: string | null;
}

export interface CreateTaskOptions {
  idempotencyKey?: string;
  userId?: string;
}

export interface CreateTaskResult {
  task: TaskRecord;
  replayed: boolean;
}

export type MaybePromise<T> = T | Promise<T>;
export type CreateTaskValue = TaskRecord | CreateTaskResult;

export type TaskRepositoryErrorCode = 'DATABASE_ERROR' | 'DATABASE_BUSY' | 'IDEMPOTENCY_CONFLICT';

export interface TaskRepositoryError extends Error {
  code: TaskRepositoryErrorCode;
  status: number;
  cause?: unknown;
}

export interface TaskPage {
  limit?: number;
  offset?: number;
}

/** Database adapter contract. Methods may be synchronous (SQLite) or asynchronous (PostgreSQL). */
export interface TaskRepositoryAdapter {
  findAll(status?: TaskStatus, page?: TaskPage): MaybePromise<TaskRecord[]>;

  findById(id: number): MaybePromise<TaskRecord | null | undefined>;

  create(task: TaskInput, options?: CreateTaskOptions): MaybePromise<CreateTaskValue>;

  update(id: number, fields: TaskUpdate): MaybePromise<TaskRecord | null | undefined>;

  remove(id: number): MaybePromise<boolean>;
}

/** Stable public application-facing contract. */
export interface TaskRepository extends TaskRepositoryAdapter {}

export interface RepositoryLogger {
  child(bindings: Record<string, unknown>): RepositoryLogger;
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface TaskRepositoryDependencies {
  adapter: TaskRepositoryAdapter;
  logger: RepositoryLogger;
}

/** Build a database-agnostic repository facade from an injected adapter. */
export declare function createTaskRepository(
  dependencies: TaskRepositoryDependencies,
): TaskRepository;
