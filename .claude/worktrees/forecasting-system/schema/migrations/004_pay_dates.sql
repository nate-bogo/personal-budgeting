CREATE TABLE IF NOT EXISTS pay_dates (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  date   TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'nyc-opa'
);
CREATE INDEX IF NOT EXISTS idx_pay_dates_date ON pay_dates(date);
