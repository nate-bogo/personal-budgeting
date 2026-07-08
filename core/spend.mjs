// Sum of negative (outflow) transactions excluding transfers and credit-card payments.
// This is the single defense against double-counting a card purchase + its payment.
export function calcSpendCents(transactions) {
  return transactions
    .filter(t => !t.isTransfer && !t.isCreditCardPayment && t.amountCents < 0)
    .reduce((sum, t) => sum + t.amountCents, 0);
}
