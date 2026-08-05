-- Add user-controlled nickname to accounts.
-- Ingest never overwrites this — set it once and it persists across pulls.
ALTER TABLE accounts ADD COLUMN nickname TEXT;

-- A DELETE FROM obligations WHERE name IN ('Car registration', 'Auto insurance') used to live
-- here, meant to clear the two synthetic seed obligations "now that real data is loaded." It
-- matched on a user-facing name with no other qualifier — a real obligation a user happened to
-- name "Auto insurance" would be silently destroyed the next time migrate.mjs ran. The seed
-- obligations it was trying to clear no longer get inserted by a migration at all (see
-- schema/seed-demo-data.mjs, run only by `npm run seed`), so there is nothing left to clean up.
