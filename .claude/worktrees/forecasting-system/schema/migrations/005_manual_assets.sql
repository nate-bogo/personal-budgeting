CREATE TABLE IF NOT EXISTS manual_assets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  assetType   TEXT NOT NULL DEFAULT 'other',
  balanceCents INTEGER NOT NULL DEFAULT 0,
  isLiability INTEGER NOT NULL DEFAULT 0,
  notes       TEXT,
  updatedAt   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
