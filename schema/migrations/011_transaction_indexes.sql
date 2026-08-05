-- Indexes for query patterns that were hitting full table scans as transactions grows:
-- date-range lookups (dashboard/forecast/cashflow), category joins, and the
-- transfer/credit-card-payment exclusion filters used on nearly every spend query.
CREATE INDEX IF NOT EXISTS idx_transactions_postedDate ON transactions(postedDate);
CREATE INDEX IF NOT EXISTS idx_transactions_categoryId ON transactions(categoryId);
CREATE INDEX IF NOT EXISTS idx_transactions_flags ON transactions(isTransfer, isCreditCardPayment, postedDate);
