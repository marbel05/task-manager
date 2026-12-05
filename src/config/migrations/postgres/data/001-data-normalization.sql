UPDATE tasks SET description = '' WHERE description IS NULL;
UPDATE tasks SET status = 'todo' WHERE status IS NULL OR status NOT IN ('todo','in_progress','done');
