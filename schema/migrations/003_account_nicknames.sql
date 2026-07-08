-- Add user-controlled nickname to accounts.
-- Ingest never overwrites this — set it once and it persists across pulls.
ALTER TABLE accounts ADD COLUMN nickname TEXT;

-- Clear the synthetic seed obligations now that real data is loaded.
-- Safe to run multiple times (WHERE clause is specific).
DELETE FROM obligations WHERE name IN ('Car registration', 'Auto insurance') AND source='manual';
