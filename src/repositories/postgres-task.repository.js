import { createHash } from 'node:crypto';
import { DatabaseError, IdempotencyConflictError } from '../errors/app-errors.js';

export function createPostgresTaskRepository({ db, logger }) {
  const log = logger.child({ layer: 'repository' });
  async function execute(operation, work) {
    const started = performance.now();
    try {
      const result = await work();
      log.info('Database operation completed', {
        operation,
        durationMs: Math.round((performance.now() - started) * 1000) / 1000,
      });
      return result;
    } catch (error) {
      log.error('Database operation failed', { operation, error });
      if (error instanceof IdempotencyConflictError) {
        throw error;
      }
      throw new DatabaseError('Database error', { cause: error });
    }
  }
  return {
    findAll(status) {
      return execute(
        'findAll',
        async () =>
          (
            await db.query(
              status
                ? 'SELECT * FROM tasks WHERE status=$1 ORDER BY id DESC'
                : 'SELECT * FROM tasks ORDER BY id DESC',
              status ? [status] : [],
            )
          ).rows,
      );
    },
    findById(id) {
      return execute(
        'findById',
        async () => (await db.query('SELECT * FROM tasks WHERE id=$1', [id])).rows[0] ?? null,
      );
    },
    create(task, { idempotencyKey, userId = 'system' } = {}) {
      return execute('create', async () => {
        const client = await db.connect();
        try {
          await client.query('BEGIN');
          if (idempotencyKey) {
            const hash = createHash('sha256').update(JSON.stringify(task)).digest('hex');
            // Serialize concurrent first-use requests for the same idempotency scope.
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
              `${userId}:${idempotencyKey}`,
            ]);
            const prior = await client.query(
              'SELECT request_hash,response_json FROM idempotency_records WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE',
              [userId, idempotencyKey],
            );
            if (prior.rowCount) {
              if (prior.rows[0].request_hash !== hash) {
                throw new IdempotencyConflictError();
              }
              await client.query('COMMIT');
              return { task: prior.rows[0].response_json, replayed: true };
            }
            const inserted = await client.query(
              'INSERT INTO tasks(title,description,status,deadline) VALUES($1,$2,$3,$4) RETURNING *',
              [task.title, task.description, task.status, task.deadline],
            );
            const created = inserted.rows[0];
            await client.query(
              'INSERT INTO idempotency_records(user_id,idempotency_key,request_hash,response_json,task_id) VALUES($1,$2,$3,$4,$5)',
              [userId, idempotencyKey, hash, JSON.stringify(created), created.id],
            );
            await client.query('COMMIT');
            return { task: created, replayed: false };
          }
          const inserted = await client.query(
            'INSERT INTO tasks(title,description,status,deadline) VALUES($1,$2,$3,$4) RETURNING *',
            [task.title, task.description, task.status, task.deadline],
          );
          await client.query('COMMIT');
          return inserted.rows[0];
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      });
    },
    update(id, fields) {
      return execute('update', async () => {
        const client = await db.connect();
        try {
          await client.query('BEGIN');
          const current = (await client.query('SELECT * FROM tasks WHERE id=$1 FOR UPDATE', [id]))
            .rows[0];
          if (!current) {
            await client.query('COMMIT');
            return null;
          }
          const updated = await client.query(
            `UPDATE tasks SET title=$1,description=$2,status=$3,deadline=$4,updated_at=now() WHERE id=$5 RETURNING *`,
            [
              fields.title ?? current.title,
              fields.description ?? current.description,
              fields.status ?? current.status,
              fields.deadline === undefined ? current.deadline : fields.deadline,
              id,
            ],
          );
          await client.query('COMMIT');
          return updated.rows[0];
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      });
    },
    remove(id) {
      return execute(
        'remove',
        async () => (await db.query('DELETE FROM tasks WHERE id=$1', [id])).rowCount > 0,
      );
    },
  };
}
