CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Structural defaults only — not user-specific financial facts. paycheck.* (a specific
-- employer's amount/schedule), the demo goals, debts, and obligations that used to be seeded
-- here moved to schema/seed-demo-data.mjs, run only by `npm run seed`, so a fresh database
-- (including the real-data bridge path) doesn't start pre-loaded with fictional financial data
-- that silently flows into the goal waterfall until a user notices and deletes it by hand.
INSERT OR IGNORE INTO settings VALUES ('buffer.starterCents',  '100000');
INSERT OR IGNORE INTO settings VALUES ('forecast.horizonDays', '90');
