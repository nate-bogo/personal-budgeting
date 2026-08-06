-- Per-account manual override for whether a connected bank account counts toward the
-- liquid balance used by Safe to Spend. NULL = auto (follow accountSubtype IN
-- ('checking','savings')); 1 = always include; 0 = always exclude. Lets an account keep an
-- accurate type classification while still being excluded from (or included in) what counts
-- as spendable cash — e.g. a savings account earmarked for something else.
ALTER TABLE accounts ADD COLUMN includeInLiquidBalance INTEGER;
