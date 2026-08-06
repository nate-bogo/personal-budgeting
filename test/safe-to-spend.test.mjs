import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSafeToSpend } from '../core/safe-to-spend.mjs';
import { runWaterfall } from '../core/waterfall.mjs';

const TODAY = '2026-06-27';

// A discretionary breakdown as buildForecast() would return it.
const DISCRETIONARY = {
  monthlyIncomeCents:      500000,  // $5,000
  monthlyCommittedCents:  -200000,  // -$2,000
  monthlyObligationsCents: -30000,  // -$300
};
const GROSS_DISCRETIONARY_CENTS =
  DISCRETIONARY.monthlyIncomeCents + DISCRETIONARY.monthlyCommittedCents + DISCRETIONARY.monthlyObligationsCents; // 270000

const GOALS = [
  { id: 1, name: 'Starter Buffer', type: 'buffer', priority: 1, targetCents: 100000, currentCents: 40000, monthlyTargetCents: null, status: 'active' },
  { id: 2, name: 'Emergency Fund', type: 'emergency', priority: 2, targetCents: 1200000, currentCents: 0, monthlyTargetCents: null, status: 'active' },
];

function allFieldsAreIntegers(obj) {
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'number') assert.ok(Number.isInteger(val), `${key} should be an integer cents value, got ${val}`);
  }
}

test('monthly.safeToSpendMonthlyCents equals waterfall.remainingCents (same goal allocation in, same number out)', () => {
  const waterfall = runWaterfall({ goals: GOALS, debts: [], discretionaryCents: GROSS_DISCRETIONARY_CENTS });
  const goalAllocationsCents = waterfall.allocations.reduce((s, a) => s + a.allocatedCents, 0);

  const result = computeSafeToSpend({
    timeline: [],
    discretionary: DISCRETIONARY,
    liquidBalanceCents: 500000,
    goalAllocationsCents,
    bufferCents: 100000,
    todayDate: TODAY,
    nextPaycheckDate: null,
  });

  assert.equal(result.monthly.safeToSpendMonthlyCents, waterfall.remainingCents);
});

test('monthly components sum exactly to the total', () => {
  const result = computeSafeToSpend({
    timeline: [],
    discretionary: DISCRETIONARY,
    liquidBalanceCents: 0,
    goalAllocationsCents: 50000,
    bufferCents: 100000,
    todayDate: TODAY,
    nextPaycheckDate: null,
  });
  const sum = result.monthly.components.reduce((s, c) => s + c.cents, 0);
  assert.equal(sum, result.monthly.safeToSpendMonthlyCents);
});

test('card statement balance never affects the monthly figure (double-counting guard)', () => {
  const base = { timeline: [], discretionary: DISCRETIONARY, liquidBalanceCents: 500000,
    goalAllocationsCents: 50000, bufferCents: 100000, todayDate: TODAY, nextPaycheckDate: null };

  const withoutCard = computeSafeToSpend(base);
  const withCard = computeSafeToSpend({ ...base, cardStatementBalanceCents: 400000, cardStatementDueDate: '2026-07-01' });

  assert.equal(withCard.monthly.safeToSpendMonthlyCents, withoutCard.monthly.safeToSpendMonthlyCents);
  assert.ok(!withCard.monthly.components.some(c => /card/i.test(c.label)),
    'monthly components must never include a card-statement line — those purchases already reduced committedRecurringCents when charged');
});

test('period view subtracts the statement balance when due before the next paycheck', () => {
  const result = computeSafeToSpend({
    timeline: [{ date: '2026-07-05', netCents: -15000 }],
    discretionary: DISCRETIONARY,
    liquidBalanceCents: 500000,
    cardStatementBalanceCents: 454712,
    cardStatementDueDate: '2026-07-09',
    goalAllocationsCents: 0,
    bufferCents: 100000,
    todayDate: TODAY,
    nextPaycheckDate: '2026-07-11',
  });
  assert.equal(result.period.cardStatementDueCents, -454712);
  const cardLine = result.period.components.find(c => c.label === 'Card statement due');
  assert.equal(cardLine.cents, -454712);
});

test('period view ignores a statement due after the next paycheck — that period will handle it', () => {
  const result = computeSafeToSpend({
    timeline: [],
    discretionary: DISCRETIONARY,
    liquidBalanceCents: 500000,
    cardStatementBalanceCents: 454712,
    cardStatementDueDate: '2026-08-01',   // after nextPaycheckDate
    goalAllocationsCents: 0,
    bufferCents: 100000,
    todayDate: TODAY,
    nextPaycheckDate: '2026-07-11',
  });
  assert.equal(result.period.cardStatementDueCents, 0);
});

test('period view sums only timeline days strictly before the next paycheck', () => {
  const result = computeSafeToSpend({
    timeline: [
      { date: '2026-07-05', netCents: -12000 },  // before next paycheck — counts
      { date: '2026-07-11', netCents:  240000 }, // the paycheck itself — must not be swept in as "committed"
      { date: '2026-07-20', netCents: -30000 },  // after next paycheck — belongs to the following period
    ],
    discretionary: DISCRETIONARY,
    liquidBalanceCents: 500000,
    goalAllocationsCents: 0,
    bufferCents: 100000,
    todayDate: TODAY,
    nextPaycheckDate: '2026-07-11',
  });
  assert.equal(result.period.committedBeforeNextPayCents, -12000);
});

test('period view is null when no upcoming paycheck date is known — degrades gracefully', () => {
  const result = computeSafeToSpend({
    timeline: [],
    discretionary: DISCRETIONARY,
    liquidBalanceCents: 500000,
    goalAllocationsCents: 0,
    bufferCents: 100000,
    todayDate: TODAY,
    nextPaycheckDate: null,
  });
  assert.equal(result.period, null);
  assert.equal(result.periodUnavailableReason, 'no-pay-date');
  assert.ok(result.monthly, 'monthly figure should still be available with no known pay date');
});

test('period view is null with a distinct reason when the liquid balance is unknown', () => {
  // This is the real-world case where accountSubtype hasn't been backfilled yet (e.g. before a
  // first bridge pull) — a known next paycheck date, but no way to know the starting balance.
  // Silently treating that as $0 would produce a confidently wrong (likely deeply negative)
  // number; the caller needs to be able to tell "unknown" apart from "known and bad."
  const result = computeSafeToSpend({
    timeline: [{ date: '2026-07-05', netCents: -12000 }],
    discretionary: DISCRETIONARY,
    liquidBalanceCents: 0,
    liquidBalanceKnown: false,
    goalAllocationsCents: 0,
    bufferCents: 100000,
    todayDate: TODAY,
    nextPaycheckDate: '2026-07-11',
  });
  assert.equal(result.period, null);
  assert.equal(result.periodUnavailableReason, 'liquid-balance-unknown');
  // Monthly never depends on liquid balance at all, so it must be completely unaffected.
  assert.ok(result.monthly.safeToSpendMonthlyCents !== undefined);
});

test('liquidBalanceKnown defaults to true — omitting it preserves existing behavior', () => {
  const result = computeSafeToSpend({
    timeline: [],
    discretionary: DISCRETIONARY,
    liquidBalanceCents: 500000,
    goalAllocationsCents: 0,
    bufferCents: 100000,
    todayDate: TODAY,
    nextPaycheckDate: '2026-07-11',
  });
  assert.ok(result.period, 'period should compute normally when liquidBalanceKnown is omitted');
  assert.equal(result.periodUnavailableReason, null);
});

test('every returned cents value is an integer', () => {
  const result = computeSafeToSpend({
    timeline: [{ date: '2026-07-05', netCents: -12345 }],
    discretionary: DISCRETIONARY,
    liquidBalanceCents: 583512,
    cardStatementBalanceCents: 454712,
    cardStatementDueDate: '2026-07-09',
    goalAllocationsCents: 33333,       // deliberately not evenly divisible — exercises the rounding paths
    bufferCents: 100000,
    todayDate: TODAY,
    nextPaycheckDate: '2026-07-11',
  });
  allFieldsAreIntegers(result.monthly);
  allFieldsAreIntegers(result.period);
  result.monthly.components.forEach(c => assert.ok(Number.isInteger(c.cents)));
  result.period.components.forEach(c => assert.ok(Number.isInteger(c.cents)));
});
