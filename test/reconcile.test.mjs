import test from 'node:test';
import assert from 'node:assert/strict';
import { matchObligations } from '../core/reconcile.mjs';

// Minimal valid transaction row — spread and override per test.
function txn(overrides) {
  return {
    id: 1, postedDate: '2026-06-15', amountCents: -8500, merchant: 'PEPCO ELECTRIC',
    rawDescription: 'PEPCO ELECTRIC BILL PAY', isTransfer: 0, isCreditCardPayment: 0,
    obligationId: null, categoryId: null,
    ...overrides,
  };
}

function ob(overrides) {
  return { id: 1, name: 'Pepco Electric', date: '2026-06-05', categoryId: null, ...overrides };
}

test('matches an obligation to a same-month transaction by fuzzy name', () => {
  const matches = matchObligations([ob({})], [txn({})]);
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0], { obligationId: 1, transactionId: 1, categoryId: null });
});

test('does not match a transaction in a different month, even with the exact same name', () => {
  const t = txn({ id: 2, postedDate: '2026-05-15' }); // May, obligation is June
  const matches = matchObligations([ob({})], [t]);
  assert.equal(matches.length, 0);
});

test('does not match a positive (inflow) transaction — must be outflow', () => {
  const t = txn({ id: 3, amountCents: 8500 }); // positive, e.g. a refund
  const matches = matchObligations([ob({})], [t]);
  assert.equal(matches.length, 0);
});

test('excludes transfers from candidates', () => {
  const t = txn({ id: 4, isTransfer: 1 });
  const matches = matchObligations([ob({})], [t]);
  assert.equal(matches.length, 0);
});

test('excludes credit-card payments from candidates', () => {
  const t = txn({ id: 5, isCreditCardPayment: 1 });
  const matches = matchObligations([ob({})], [t]);
  assert.equal(matches.length, 0);
});

test('never assigns the same transaction to two obligations', () => {
  const t = txn({ id: 6, merchant: 'RENT PAYMENT' });
  const obligations = [
    ob({ id: 10, name: 'Rent', date: '2026-06-01' }),
    ob({ id: 11, name: 'Rent', date: '2026-06-28' }), // duplicate obligation, same month, same name
  ];
  const matches = matchObligations(obligations, [t]);
  assert.equal(matches.length, 1, 'only one obligation should claim the single transaction');
  assert.equal(matches[0].transactionId, 6);
});

test('picks the transaction closest in date to the obligation when multiple candidates match', () => {
  const near = txn({ id: 20, postedDate: '2026-06-06' }); // 1 day off
  const far  = txn({ id: 21, postedDate: '2026-06-25' }); // 20 days off
  const matches = matchObligations([ob({ date: '2026-06-05' })], [far, near]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].transactionId, 20, 'the nearer-dated transaction should win');
});

test('an obligation name shorter than 3 chars after normalization is skipped entirely', () => {
  const matches = matchObligations([ob({ name: 'AC' })], [txn({ merchant: 'AC' })]);
  assert.equal(matches.length, 0);
});

test('a transaction whose merchant normalizes under 3 chars is not a candidate', () => {
  // Obligation name is long enough, but the only candidate transaction's merchant is too short.
  const matches = matchObligations(
    [ob({ name: 'AC Repair Co' })],
    [txn({ merchant: 'AC' })]
  );
  assert.equal(matches.length, 0);
});

test('matches when the transaction merchant contains the obligation name (substring, either direction)', () => {
  const matches = matchObligations(
    [ob({ name: 'Pepco' })],
    [txn({ merchant: 'PEPCO ELECTRIC UTILITY CO' })]
  );
  assert.equal(matches.length, 1);
});

test('matches when the obligation name contains the transaction merchant (substring, either direction)', () => {
  const matches = matchObligations(
    [ob({ name: 'Pepco Electric Monthly Bill' })],
    [txn({ merchant: 'PEPCO' })]
  );
  assert.equal(matches.length, 1);
});

test('falls back to rawDescription when merchant is missing', () => {
  const t = txn({ merchant: null, rawDescription: 'PEPCO ELECTRIC AUTOPAY' });
  const matches = matchObligations([ob({})], [t]);
  assert.equal(matches.length, 1);
});

test('a transaction already claimed by another obligation (obligationId set) is never a candidate', () => {
  const t = txn({ id: 30, obligationId: 99 });
  const matches = matchObligations([ob({})], [t]);
  assert.equal(matches.length, 0, 'already-linked transactions must not be reassigned');
});

test('carries the obligation categoryId into the match, defaulting to null', () => {
  const withCat = matchObligations([ob({ categoryId: 7 })], [txn({})]);
  assert.equal(withCat[0].categoryId, 7);

  const withoutCat = matchObligations([ob({ id: 2, categoryId: undefined })], [txn({ id: 31 })]);
  assert.equal(withoutCat[0].categoryId, null);
});

test('an obligation with no matching candidates in its month produces no match, others still process', () => {
  const obligations = [
    ob({ id: 1, name: 'Pepco Electric', date: '2026-06-05' }),
    ob({ id: 2, name: 'Nonexistent Payee', date: '2026-06-10' }),
  ];
  const matches = matchObligations(obligations, [txn({})]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].obligationId, 1);
});
