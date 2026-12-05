# ADR 0008: Separate structural and data migration lifecycles

- Status: Accepted

## Context

The previous PostgreSQL migration runner loaded every SQL file from one directory during application startup. That mixed schema changes with potentially expensive or data-affecting backfills. During blue-green deployment, startup work must be predictable, repeatable, and compatible with both the old and candidate application versions. Long-running index builds must not delay container readiness.

## Decision

- Structural migrations live in `src/config/migrations/postgres/structural/` and are the only migrations executed automatically by hosted application startup.
- Data backfills and transformations live in `src/config/migrations/postgres/data/` and run only through the explicit `npm run migrate:data` operation.
- Structural and data migrations use independent ledgers (`schema_migrations` and `data_migrations`) and independent PostgreSQL advisory transaction locks.
- Each migration is executed in a transaction with its ledger insert. The runner stores a SHA-256 checksum, rejects edits to already-applied migrations, and upgrades existing structural ledgers without deleting their history.
- Seed data is an independent opt-in operation (`npm run seed` / `npm run db:seed`) and is protected against concurrent duplicate execution.
- Index creation is an independent operation (`npm run db:indexes`) using `CREATE INDEX CONCURRENTLY`; it is never run in application startup or inside a migration transaction.
- Schema changes follow expand-contract. Data migrations must be compatible with both active application colors until the old color is retired.

## Consequences

Container startup performs only short structural migrations and database readiness checks. Data transformations and index builds are explicit operational tasks and can be scheduled independently. Operators must run required data migrations and index creation as release tasks when a release calls for them; they are not silently run by every container restart. A failed migration rolls back its SQL and ledger record together, so it can be safely retried after the cause is fixed.
