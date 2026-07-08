// NYC OPA biweekly pay schedule seeder.
// 2026 dates are from the official OPA Holiday and Pay Calendar PDF.
// 2027-2029 are projected using the same biweekly-Friday pattern with known
// holiday adjustments (when the scheduled Friday is an observed NYC holiday,
// the payday shifts to the Thursday before).

// NYC-observed holidays that fall on a biweekly payday Friday
const FRIDAY_HOLIDAYS = new Set([
  '2026-06-19', // Juneteenth
  '2026-07-03', // Independence Day (observed)
  '2027-01-01', // New Year's Day — payday shifts to 2026-12-31
  '2027-06-18', // Juneteenth observed (Jun 19 is Sat in 2027) — shifts to 2027-06-17
  // 2028-2029: no biweekly Friday conflicts with NYC holidays on this schedule
]);

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

export function seedPayDates(db) {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO pay_dates (date, source) VALUES (?, ?)`
  );

  const insertMany = db.transaction((rows) => {
    for (const { date, source } of rows) insert.run(date, source);
  });

  const rows = [];
  // Anchor: 2026-01-02 is the first 2026 payday (confirmed from OPA PDF).
  // Generate 80 biweekly Fridays — covers Jan 2026 through Jan 2029.
  let scheduled = '2026-01-02';
  for (let i = 0; i < 80; i++) {
    const actual = FRIDAY_HOLIDAYS.has(scheduled)
      ? addDays(scheduled, -1)   // shift to Thursday
      : scheduled;
    const source = actual <= '2026-12-31' ? 'nyc-opa-2026' : 'nyc-opa-projected';
    rows.push({ date: actual, source });
    scheduled = addDays(scheduled, 14);
  }

  insertMany(rows);
  const existing = db.prepare('SELECT COUNT(*) AS n FROM pay_dates').get();
  console.log(`pay_dates: ${existing.n} rows total (seeded ${rows.length} this run, dupes skipped)`);
}
