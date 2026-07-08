import test from 'node:test';
import assert from 'node:assert/strict';
import { calcSpendCents } from '../core/spend.mjs';

// The critical invariant: a card purchase followed by its payment counts once.
// The payment appears on two sides (debit from checking, credit to card) — both excluded.

test('card purchase counts once; both sides of payment excluded', () => {
  const txns = [
    // the purchase — should count
    { amountCents: -8750, isTransfer: 0, isCreditCardPayment: 0 },
    // payment from checking — excluded
    { amountCents: -25000, isTransfer: 1, isCreditCardPayment: 1 },
    // payment received on card — excluded (positive, but also flagged)
    { amountCents: 25000, isTransfer: 1, isCreditCardPayment: 1 },
  ];
  assert.equal(calcSpendCents(txns), -8750);
});

test('transfers excluded from spend', () => {
  const txns = [
    { amountCents: -50000, isTransfer: 1, isCreditCardPayment: 0 },
    { amountCents: -1299,  isTransfer: 0, isCreditCardPayment: 0 },
  ];
  assert.equal(calcSpendCents(txns), -1299);
});

test('income (positive, not transfer) excluded from spend', () => {
  const txns = [
    { amountCents: 240000, isTransfer: 0, isCreditCardPayment: 0 }, // paycheck
    { amountCents: -5000,  isTransfer: 0, isCreditCardPayment: 0 },
  ];
  assert.equal(calcSpendCents(txns), -5000);
});

test('zero spend when all transactions are transfers or payments', () => {
  const txns = [
    { amountCents: -25000, isTransfer: 1, isCreditCardPayment: 1 },
    { amountCents: 25000,  isTransfer: 1, isCreditCardPayment: 1 },
    { amountCents: -50000, isTransfer: 1, isCreditCardPayment: 0 },
  ];
  assert.equal(calcSpendCents(txns), 0);
});

test('empty array returns 0', () => {
  assert.equal(calcSpendCents([]), 0);
});
