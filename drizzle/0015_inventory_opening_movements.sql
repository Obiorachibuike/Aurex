-- Opening inventory snapshots are kept in "inventory_opening_balances". They intentionally are
-- not inserted as "OPENING_BALANCE" movements here: PostgreSQL does not allow a newly-added enum
-- value to be used in the same transaction that adds it (the migration runner applies all pending
-- migrations atomically). New openings written by the application use the typed service path
-- (`seedOpeningMovementTx`) after the enum value is committed, so they remain idempotent and
-- visible in movement history without making a fresh install fail.
SELECT 1;
