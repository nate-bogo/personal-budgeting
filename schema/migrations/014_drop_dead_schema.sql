-- Drops schema that nothing in the app reads or writes.
--
-- allocations (001_init.sql): a monthly goal-allocation ledger table. Nothing ever inserted into
-- it — the actual per-goal allocation figure is computed fresh on every request by
-- core/waterfall.mjs and returned as an in-memory `waterfall.allocations` array (a same-named
-- but unrelated JS value; grep confirms no SQL in the codebase references this table). No other
-- table has a foreign key pointing at allocations.id, so it's a safe leaf-table drop.
--
-- transactions.splitWith (007_split_with.sql): added for a bill-splitting feature that was never
-- built — not read or written anywhere in api/, web/, core/, or ingest/.
DROP TABLE IF EXISTS allocations;
ALTER TABLE transactions DROP COLUMN splitWith;
