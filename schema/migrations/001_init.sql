CREATE TABLE accounts (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  name                  TEXT NOT NULL,
  institution           TEXT,
  accountType           TEXT NOT NULL CHECK(accountType IN ('asset','liability')),
  sourceType            TEXT NOT NULL DEFAULT 'openbudget',
  sourceAccountId       TEXT NOT NULL,
  lastFour              TEXT,
  lastKnownBalanceCents INTEGER NOT NULL DEFAULT 0,
  createdAt             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updatedAt             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX idx_accounts_source ON accounts(sourceType, sourceAccountId);

CREATE TABLE categories (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL UNIQUE,
  type     TEXT NOT NULL CHECK(type IN ('income','expense','transfer')),
  isActive INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE categorization_rules (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  priority        INTEGER NOT NULL DEFAULT 100,
  enabled         INTEGER NOT NULL DEFAULT 1,
  method          TEXT NOT NULL CHECK(method IN ('merchant-exact','merchant-contains','description','amount','account')),
  matchValue      TEXT NOT NULL,
  targetCategoryId INTEGER NOT NULL REFERENCES categories(id),
  source          TEXT NOT NULL CHECK(source IN ('user','seed')) DEFAULT 'seed',
  matchCount      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE transactions (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  accountId             INTEGER NOT NULL REFERENCES accounts(id),
  sourceTransactionId   TEXT NOT NULL,
  postedDate            TEXT NOT NULL,
  amountCents           INTEGER NOT NULL,
  merchant              TEXT,
  normalizedMerchant    TEXT,
  rawDescription        TEXT,
  categoryId            INTEGER REFERENCES categories(id),
  reviewStatus          TEXT NOT NULL DEFAULT 'needsReview' CHECK(reviewStatus IN ('needsReview','approved')),
  suggestedCategoryId   INTEGER REFERENCES categories(id),
  suggestionSource      TEXT CHECK(suggestionSource IN ('rule','model') OR suggestionSource IS NULL),
  isPending             INTEGER NOT NULL DEFAULT 0,
  isTransfer            INTEGER NOT NULL DEFAULT 0,
  isCreditCardPayment   INTEGER NOT NULL DEFAULT 0,
  rawImportData         TEXT,
  createdAt             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updatedAt             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX idx_transactions_dedup ON transactions(accountId, sourceTransactionId);

CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entityType  TEXT NOT NULL,
  entityId    INTEGER NOT NULL,
  action      TEXT NOT NULL,
  beforeJSON  TEXT,
  afterJSON   TEXT,
  createdAt   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE goals (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,
  type              TEXT NOT NULL CHECK(type IN ('buffer','emergency','debt','sinking','retirement')),
  priority          INTEGER NOT NULL DEFAULT 100,
  targetCents       INTEGER,
  currentCents      INTEGER NOT NULL DEFAULT 0,
  monthlyTargetCents INTEGER,
  horizon           TEXT CHECK(horizon IN ('near','mid','far','ongoing') OR horizon IS NULL),
  status            TEXT NOT NULL DEFAULT 'active',
  notes             TEXT
);

CREATE TABLE debts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  balanceCents     INTEGER NOT NULL DEFAULT 0,
  aprBasisPoints   INTEGER NOT NULL DEFAULT 0,
  minPaymentCents  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE allocations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  month       TEXT NOT NULL,
  goalId      INTEGER NOT NULL REFERENCES goals(id),
  amountCents INTEGER NOT NULL
);

CREATE TABLE obligations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  date          TEXT NOT NULL,
  typicalCents  INTEGER,
  linkedGoalId  INTEGER REFERENCES goals(id),
  source        TEXT NOT NULL CHECK(source IN ('manual','calendar','recurring-detected')) DEFAULT 'manual',
  confirmed     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE forecast_snapshots (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  createdAt                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  discretionaryMonthlyCents INTEGER,
  payloadJSON               TEXT
);
