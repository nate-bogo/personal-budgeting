ALTER TABLE manual_assets ADD COLUMN accountSubtype       TEXT;
ALTER TABLE manual_assets ADD COLUMN interestRateBps      INTEGER;
ALTER TABLE manual_assets ADD COLUMN termMonths           INTEGER;
ALTER TABLE manual_assets ADD COLUMN minimumPaymentCents  INTEGER;
ALTER TABLE manual_assets ADD COLUMN originalBalanceCents INTEGER;
ALTER TABLE manual_assets ADD COLUMN originationDate      TEXT;
ALTER TABLE manual_assets ADD COLUMN annualContributionCents   INTEGER;
ALTER TABLE manual_assets ADD COLUMN employerContributionCents INTEGER;
ALTER TABLE manual_assets ADD COLUMN isPretax             INTEGER NOT NULL DEFAULT 0;
ALTER TABLE manual_assets ADD COLUMN expectedReturnBps    INTEGER;

CREATE TABLE IF NOT EXISTS asset_balance_history (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  assetId   INTEGER NOT NULL REFERENCES manual_assets(id) ON DELETE CASCADE,
  date      TEXT NOT NULL,
  balanceCents INTEGER NOT NULL,
  notes     TEXT,
  createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_abh_asset_date ON asset_balance_history(assetId, date);
