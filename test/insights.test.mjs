import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeCategoryTrends, computeSavingsRateHistory, detectAnomalies, buildInsights } from '../core/insights.mjs';

const TODAY = '2026-06-27';

function txn(overrides) {
  return {
    id: null, merchant: 'MERCHANT', normalizedMerchant: 'MERCHANT',
    postedDate: TODAY, amountCents: -1000, categoryId: 1, categoryName: 'Dining', categoryType: 'expense',
    isTransfer: 0, isCreditCardPayment: 0,
    ...overrides,
  };
}

test('computeCategoryTrends flags a category spending well above its baseline', () => {
  const txns = [
    // Baseline: $100/mo for 3 months (90-120 days back through 30-120 days back)
    txn({ postedDate: '2026-03-05', amountCents: -10000, categoryId: 1, categoryName: 'Dining' }),
    txn({ postedDate: '2026-04-05', amountCents: -10000, categoryId: 1, categoryName: 'Dining' }),
    txn({ postedDate: '2026-05-05', amountCents: -10000, categoryId: 1, categoryName: 'Dining' }),
    // Recent 30 days: $300 — a 3x jump
    txn({ postedDate: '2026-06-20', amountCents: -30000, categoryId: 1, categoryName: 'Dining' }),
  ];
  const trends = computeCategoryTrends(txns, TODAY);
  const dining = trends.find(t => t.categoryId === 1);
  assert.ok(dining, 'dining category should appear');
  assert.equal(dining.direction, 'up');
  assert.ok(dining.significant, 'a 3x jump should be flagged significant');
  assert.equal(dining.projectedNextMonthCents, 30000);
});

test('computeCategoryTrends ignores tiny categories below the dollar floor', () => {
  const txns = [
    txn({ postedDate: '2026-06-20', amountCents: -500, categoryId: 2, categoryName: 'Misc' }),
  ];
  const trends = computeCategoryTrends(txns, TODAY);
  const misc = trends.find(t => t.categoryId === 2);
  assert.ok(misc && !misc.significant, 'a $5 category should not be flagged significant');
});

test('computeSavingsRateHistory only counts full calendar months and computes rate correctly', () => {
  const txns = [
    txn({ postedDate: '2026-05-01', amountCents: 300000, categoryId: 9, categoryType: 'income' }),
    txn({ postedDate: '2026-05-10', amountCents: -200000, categoryId: 1, categoryType: 'expense' }),
    // Current (partial) month must be excluded
    txn({ postedDate: '2026-06-05', amountCents: 300000, categoryId: 9, categoryType: 'income' }),
  ];
  const { history, trailingAvgRate } = computeSavingsRateHistory(txns, TODAY, 6);
  assert.equal(history.length, 1, 'only the full May month should be counted');
  assert.equal(history[0].month, '2026-05');
  assert.equal(history[0].savingsCents, 100000);
  assert.ok(Math.abs(history[0].savingsRate - 1 / 3) < 1e-9);
  assert.ok(Math.abs(trailingAvgRate - 1 / 3) < 1e-9);
});

test('detectAnomalies flags a charge well above merchant history', () => {
  const txns = [
    txn({ postedDate: '2026-04-01', amountCents: -5000, merchant: 'BIG STORE', normalizedMerchant: 'BIG STORE' }),
    txn({ postedDate: '2026-04-15', amountCents: -5200, merchant: 'BIG STORE', normalizedMerchant: 'BIG STORE' }),
    txn({ postedDate: '2026-06-15', amountCents: -18000, merchant: 'BIG STORE', normalizedMerchant: 'BIG STORE' }),
  ];
  const anomalies = detectAnomalies(txns, TODAY);
  assert.equal(anomalies.length, 1);
  assert.equal(anomalies[0].merchant, 'BIG STORE');
  assert.ok(anomalies[0].multiple >= 1.75);
});

test('detectAnomalies requires at least two prior occurrences before judging', () => {
  const txns = [
    txn({ postedDate: '2026-06-15', amountCents: -18000, merchant: 'NEW PLACE', normalizedMerchant: 'NEW PLACE' }),
  ];
  const anomalies = detectAnomalies(txns, TODAY);
  assert.equal(anomalies.length, 0, 'a single occurrence has no baseline to compare against');
});

test('buildInsights surfaces a critical insight for crunch windows and sorts by severity', () => {
  const insights = buildInsights({
    discretionary: { monthlyIncomeCents: 500000, monthlyCommittedCents: -400000, monthlyDiscretionaryCents: 100000 },
    crunchWindows: [{ startDate: '2026-07-10', endDate: '2026-07-20', lowestBalanceCents: -5000, shortfallCents: 105000 }],
    possibleCrunchWindows: [],
    categoryTrends: [],
    savingsRate: { history: [], trailingAvgRate: null },
    anomalies: [],
    recurringExpenses: [],
  });
  assert.ok(insights.length >= 2);
  assert.equal(insights[0].severity, 'critical', 'the crunch window should sort first');
  assert.ok(insights.some(i => i.category === 'discretionary'));
});

test('buildInsights reports a positive surplus insight when discretionary is positive', () => {
  const insights = buildInsights({
    discretionary: { monthlyIncomeCents: 500000, monthlyCommittedCents: -200000, monthlyDiscretionaryCents: 300000 },
    crunchWindows: [],
    possibleCrunchWindows: [],
  });
  const surplus = insights.find(i => i.category === 'discretionary');
  assert.equal(surplus.severity, 'positive');
});
