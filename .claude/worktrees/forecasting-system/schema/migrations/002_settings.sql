CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT OR IGNORE INTO settings VALUES ('paycheck.anchorDate',  '2026-06-27');
INSERT OR IGNORE INTO settings VALUES ('paycheck.amountCents', '240000');
INSERT OR IGNORE INTO settings VALUES ('paycheck.periodDays',  '14');
INSERT OR IGNORE INTO settings VALUES ('buffer.starterCents',  '100000');
INSERT OR IGNORE INTO settings VALUES ('forecast.horizonDays', '90');

-- Seed goals (waterfall levels 1–4)
INSERT OR IGNORE INTO goals (name, type, priority, targetCents, currentCents, monthlyTargetCents, horizon, status)
VALUES
  ('Starter Buffer',  'buffer',     1,  100000,    156340, NULL,  'near',    'active'),
  ('Emergency Fund',  'emergency',  2,  1200000,        0, NULL,  'near',    'active'),
  ('Travel Fund',     'sinking',    3,  200000,         0, 10000, 'far',     'active'),
  ('457b Retirement', 'retirement', 4,  NULL,           0, 15000, 'ongoing', 'active');

-- Seed debts
INSERT OR IGNORE INTO debts (name, balanceCents, aprBasisPoints, minPaymentCents)
VALUES
  ('Student Loan A', 1800000, 650, 25000),
  ('Student Loan B',  500000, 450, 10000);

-- Seed obligations that create a crunch window in July (between Jul 11 and Jul 25 paychecks)
INSERT OR IGNORE INTO obligations (name, date, typicalCents, source, confirmed)
VALUES
  ('Car registration', '2026-07-15', 90000, 'manual', 1),
  ('Auto insurance',   '2026-07-18', 75000, 'manual', 1);
