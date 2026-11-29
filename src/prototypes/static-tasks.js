/**
 * Static seed data for the database-free prototype.
 * Dates are fixed so that responses are deterministic.
 */
export const STATIC_TASKS = Object.freeze([
  Object.freeze({
    id: 1,
    title: 'Write the technical specification',
    description: 'Describe the API, data model and error scenarios.',
    status: 'done',
    deadline: '2026-10-01',
    created_at: '2026-09-20 09:00:00',
    updated_at: '2026-09-30 17:45:00',
  }),
  Object.freeze({
    id: 2,
    title: 'Implement the REST API',
    description: 'Routes, controllers, services and repositories.',
    status: 'in_progress',
    deadline: '2026-10-15T18:00:00Z',
    created_at: '2026-09-21 10:30:00',
    updated_at: '2026-10-05 12:00:00',
  }),
  Object.freeze({
    id: 3,
    title: 'Prepare the defense',
    description: '',
    status: 'todo',
    deadline: null,
    created_at: '2026-09-22 08:15:00',
    updated_at: '2026-09-22 08:15:00',
  }),
]);
