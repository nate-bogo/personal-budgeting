import Database from 'better-sqlite3';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Synthetic demo paycheck settings/goals/debts/obligations that pair with fixtures/seed.json's
// accounts and transactions to make the seed scenario exercisable end to end (waterfall, crunch
// windows). Deliberately NOT run by schema/migrate.mjs — only by `npm run seed` — so a fresh
// database (including the real-data bridge path) starts with no paycheck configured and zero
// goals/debts, instead of a fake $2,400 paycheck, four fictional goals, and two fake student
// loans that silently flow into the forecast/waterfall until a user notices and deletes them by
// hand. Idempotent: skips entirely if goals already exist, so re-running `npm run seed` on a DB
// that already has real user-entered goals is a no-op rather than adding duplicates.
export function seedDemoData(db) {
  const existing = db.prepare('SELECT COUNT(*) AS n FROM goals').get();
  if (existing.n > 0) {
    console.log('seed-demo-data: goals already present, skipping');
    return;
  }

  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  const insertGoal = db.prepare(`
    INSERT INTO goals (name, type, priority, targetCents, currentCents, monthlyTargetCents, horizon, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertDebt = db.prepare(`
    INSERT INTO debts (name, balanceCents, aprBasisPoints, minPaymentCents) VALUES (?, ?, ?, ?)
  `);
  const insertObligation = db.prepare(`
    INSERT INTO obligations (name, date, typicalCents, source, confirmed) VALUES (?, ?, ?, ?, ?)
  `);

  const seedAll = db.transaction(() => {
    insertSetting.run('paycheck.anchorDate',  '2026-06-27');
    insertSetting.run('paycheck.amountCents', '240000');
    insertSetting.run('paycheck.periodDays',  '14');

    insertGoal.run('Starter Buffer',  'buffer',     1,  100000,    156340, null,  'near',    'active');
    insertGoal.run('Emergency Fund',  'emergency',  2,  1200000,        0, null,  'near',    'active');
    insertGoal.run('Travel Fund',     'sinking',    3,  200000,         0, 10000, 'far',     'active');
    insertGoal.run('457b Retirement', 'retirement', 4,  null,           0, 15000, 'ongoing', 'active');

    insertDebt.run('Student Loan A', 1800000, 650, 25000);
    insertDebt.run('Student Loan B',  500000, 450, 10000);

    // Creates a crunch window in July (between the Jul 11 and Jul 25 paychecks) for the
    // forecast/crunch-window UI to have something to show against the seed fixture's dates.
    insertObligation.run('Car registration', '2026-07-15', 90000, 'manual', 1);
    insertObligation.run('Auto insurance',   '2026-07-18', 75000, 'manual', 1);
  });
  seedAll();

  console.log('seed-demo-data: paycheck settings, 4 goals, 2 debts, 2 obligations seeded');
}

// Allow `node schema/seed-demo-data.mjs` to run standalone (called by `npm run seed`). Compares
// resolved filesystem paths rather than raw URLs — import.meta.url percent-encodes spaces
// (common in this project's path) while process.argv[1] doesn't, so a naive string/URL
// comparison never matches (see bridge/backup.mjs for the same pattern).
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const db = new Database(join(dirname(fileURLToPath(import.meta.url)), '../data/finplan.sqlite'));
  db.pragma('foreign_keys = ON');
  seedDemoData(db);
  db.close();
}
