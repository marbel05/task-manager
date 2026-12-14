import { createHash } from 'node:crypto';
import { DatabaseError, IdempotencyConflictError } from '../errors/app-errors.js';

export function createPostgresTaskRepository({ db }) {
  async function execute(work) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        throw error;
      }
      throw new DatabaseError('Database error', { cause: error });
    }
  }

  return {
    findAll(status, { limit = 50, offset = 0 } = {}) {
      return execute(async () => {
        const query = status
          ? {
              text: 'SELECT * FROM tasks WHERE status=$1 ORDER BY id DESC LIMIT $2 OFFSET $3',
              values: [status, limit, offset],
            }
          : {
              text: 'SELECT * FROM tasks ORDER BY id DESC LIMIT $1 OFFSET $2',
              values: [limit, offset],
            };

        return (await db.query(query.text, query.values)).rows;
      });
    },

    findById(id) {
      return execute(
        async () => (await db.query('SELECT * FROM tasks WHERE id=$1', [id])).rows[0] ?? null,
      );
    },

    create(task, { idempotencyKey, userId = 'system' } = {}) {
      return execute(async () => {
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
      return execute(async () => {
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
            'UPDATE tasks SET title=$1,description=$2,status=$3,deadline=$4,updated_at=now() WHERE id=$5 RETURNING *',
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
        async () => (await db.query('DELETE FROM tasks WHERE id=$1', [id])).rowCount > 0,
      );
    },
  };
}
