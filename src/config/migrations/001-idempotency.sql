-- Applied idempotently by createDatabase() before the HTTP server starts.
CREATE TABLE IF NOT EXISTS idempotency_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  task_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_idempotency_records_created_at
  ON idempotency_records(created_at);
CREATE INDEX IF NOT EXISTS idx_idempotency_records_task_id
  ON idempotency_records(task_id);
