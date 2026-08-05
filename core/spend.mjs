// The single defense against double-counting a card purchase + its payment: a transfer moves
// money between the user's own accounts, and a credit-card payment is the same dollar amount
// already counted once as the underlying purchase — showing both would double it.
//
// Previously this predicate lived only inside calcSpendCents() below, which nothing outside its
// own test imported — the real defense was hand-copied as raw SQL/JS across ~17 sites in 5 route
// files instead. Exporting it here means those sites reference one definition; a query that
// forgets the exclusion is now a `SPEND_FILTER_SQL` that isn't there rather than a subtly wrong
// hand-typed WHERE clause.
//
// SPEND_FILTER_SQL / SPEND_FILTER_SQL_T are the same predicate as a raw SQL fragment for queries
// that can't run in JS (aggregates, GROUP BY). Use the _T variant when the query aliases the
// transactions table as `t` (i.e. it JOINs); use the bare variant for an unaliased `transactions`.
export const SPEND_FILTER_SQL   = 'isTransfer = 0 AND isCreditCardPayment = 0';
export const SPEND_FILTER_SQL_T = 't.isTransfer = 0 AND t.isCreditCardPayment = 0';

// Same predicate for in-memory filtering (core/reconcile.mjs, api/routes/cashflow.mjs's
// period-bucketing loop) — anywhere rows are already fetched and filtered in JS instead of SQL.
export function isSpendEligible(t) {
  return !t.isTransfer && !t.isCreditCardPayment;
}

// Sum of negative (outflow) transactions excluding transfers and credit-card payments.
export function calcSpendCents(transactions) {
  return transactions
    .filter(t => isSpendEligible(t) && t.amountCents < 0)
    .reduce((sum, t) => sum + t.amountCents, 0);
}
