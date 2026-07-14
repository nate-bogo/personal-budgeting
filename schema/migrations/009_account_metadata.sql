-- Metadata fields for connected bank accounts (ingest never touches these)
ALTER TABLE accounts ADD COLUMN interestRateBps           INTEGER;
ALTER TABLE accounts ADD COLUMN expectedReturnBps         INTEGER;
ALTER TABLE accounts ADD COLUMN annualContributionCents   INTEGER;
ALTER TABLE accounts ADD COLUMN employerContributionCents INTEGER;
ALTER TABLE accounts ADD COLUMN isPretax                  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN accountSubtype            TEXT;
