-- Statement-level detail for liability accounts (credit cards, loans), sourced from
-- OpenBudget's get_liabilities. Additive and optional: NULL for any account the bridge
-- hasn't pulled liability detail for yet, so existing fixtures/bundles keep working unchanged.
--
-- statementBalanceCents is stored positive = owed, matching get_liabilities' own convention;
-- this is the one field in the schema that is NOT "positive = money in" like transactions and
-- balances are (see CLAUDE.md sign convention) — it represents a debt amount, not a flow.
ALTER TABLE accounts ADD COLUMN statementBalanceCents INTEGER;
ALTER TABLE accounts ADD COLUMN statementDueDate       TEXT;
ALTER TABLE accounts ADD COLUMN minimumPaymentCents    INTEGER;
ALTER TABLE accounts ADD COLUMN aprBasisPoints          INTEGER;
ALTER TABLE accounts ADD COLUMN creditLimitCents        INTEGER;
