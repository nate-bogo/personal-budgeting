import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildForecast } from '../core/forecast.mjs';

// Fixed "today" so tests are deterministic regardless of system clock.
const TODAY = '2026-06-27';
const PAYCHECK_CONFIG = { anchorDate: TODAY, amountCents: 240000, periodDays: 14 };
const BUFFER = 100000; // $1,000

function makeTxns(merchant, dates, amountCents) {
  return dates.map(postedDate => ({
    normalizedMerchant: merchant,
    merchant,
    postedDate,
    amountCents,
    isTransfer: 0,
    isCreditCardPayment: 0,
    isPending: 0,
    categoryId: null,
  }));
}

// Rent: 5 occurrences exactly 30 days apart starting Feb 1.
const RENT_DATES = ['2026-02-01', '2026-03-03', '2026-04-02', '2026-05-02', '2026-06-01'];
const RENT_TXNS  = makeTxns('RENT PAYMENT', RENT_DATES, -120000);

// Whole Foods: 9 occurrences exactly 14 days apart starting Feb 11.
const WF_DATES = ['2026-02-11','2026-02-25','2026-03-11','2026-03-25',
                  '2026-04-08','2026-04-22','2026-05-06','2026-05-20','2026-06-03'];
const WF_TXNS  = makeTxns('WHOLE FOODS MARKET', WF_DATES, -8750);

test('detects monthly recurring from 5 occurrences', () => {
  const result = buildForecast({
    transactions: RENT_TXNS,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  const rent = result.recurringExpenses.find(r => r.merchant === 'RENT PAYMENT');
  assert.ok(rent,                              'rent should be detected');
  assert.equal(rent.frequency,  'monthly',     'should classify as monthly');
  assert.equal(rent.amountCents, -120000,      'amount should match');
  assert.equal(rent.confidence,  'high',       'should be high confidence with 5 occurrences');
});

test('detects biweekly recurring from 9 occurrences', () => {
  const result = buildForecast({
    transactions: WF_TXNS,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  const wf = result.recurringExpenses.find(r => r.merchant === 'WHOLE FOODS MARKET');
  assert.ok(wf,                              'Whole Foods should be detected');
  assert.equal(wf.frequency, 'biweekly',    'should classify as biweekly');
  assert.equal(wf.intervalDays, 14,         'interval should be 14 days');
});

test('paychecks project strictly after today', () => {
  const result = buildForecast({
    transactions: [],
    paycheckConfig: { anchorDate: TODAY, amountCents: 240000, periodDays: 14 },
    obligations: [],
    currentBalanceCents: 100000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  assert.ok(result.projectedPaychecks.length > 0, 'should project paychecks');
  assert.ok(
    result.projectedPaychecks.every(p => p.date > TODAY),
    'all projected paychecks must be after today'
  );
  // Anchor = Jun 27, first future = Jun 27 + 14 = Jul 11
  assert.equal(result.projectedPaychecks[0].date, '2026-07-11');
  assert.equal(result.projectedPaychecks[0].amountCents, 240000);
});

test('crunch window flagged when balance dips below buffer before paycheck', () => {
  // Balance $1,563.40 → rent $1,200 on Jul 1 → remaining $363.40 < $1,000 buffer
  const result = buildForecast({
    transactions: RENT_TXNS,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 156340,
    horizonDays: 90,
    bufferCents: 100000,
    todayDate: TODAY,
  });
  assert.ok(result.crunchWindows.length > 0,           'should detect at least one crunch window');
  assert.ok(result.crunchWindows[0].lowestBalanceCents < 100000, 'lowest balance should be below buffer');
  assert.ok(result.crunchWindows[0].shortfallCents > 0, 'shortfall should be positive');
});

test('obligations appear in timeline as outflows', () => {
  const result = buildForecast({
    transactions: [],
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [
      { id: 1, name: 'Car registration', date: '2026-07-15', typicalCents: 90000, source: 'manual', confirmed: 1 },
    ],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  const day = result.timeline.find(d => d.date === '2026-07-15');
  assert.ok(day, 'Jul 15 should appear in timeline');
  const ob = day.events.find(e => e.source === 'obligation');
  assert.ok(ob,                          'should have obligation event');
  assert.equal(ob.amountCents, -90000,   'obligation amount is negative (outflow)');
});

test('single-occurrence merchant is not detected as recurring', () => {
  const txns = [{ normalizedMerchant: 'ONE SHOT INC', merchant: 'ONE SHOT INC',
                  postedDate: '2026-03-15', amountCents: -50000,
                  isTransfer: 0, isCreditCardPayment: 0, isPending: 0, categoryId: null }];
  const result = buildForecast({
    transactions: txns,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  const hit = result.recurringItems.find(r => r.merchant === 'ONE SHOT INC');
  assert.ok(!hit, 'single-occurrence merchant should not be recurring');
});

test('balanceCurve tracks cumulative balance across the full timeline', () => {
  const result = buildForecast({
    transactions: RENT_TXNS,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  assert.equal(result.balanceCurve.length, result.timeline.length);
  const lastDay = result.timeline[result.timeline.length - 1];
  const lastCurve = result.balanceCurve[result.balanceCurve.length - 1];
  assert.equal(lastCurve.date, lastDay.date);
  const expectedTotal = result.timeline.reduce((s, d) => s + d.netCents, 0);
  assert.equal(lastCurve.balanceCents, 500000 + expectedTotal);
});

test('balanceRange worst case is never above best case', () => {
  // Whole Foods has real amount variance (min/max differ), so the band should be non-degenerate.
  const result = buildForecast({
    transactions: WF_TXNS,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  assert.equal(result.balanceRange.best.length, result.balanceRange.worst.length);
  for (let i = 0; i < result.balanceRange.best.length; i++) {
    assert.ok(
      result.balanceRange.worst[i].balanceCents <= result.balanceRange.best[i].balanceCents,
      `worst case should never exceed best case at ${result.balanceRange.best[i].date}`
    );
  }
});

test('possibleCrunchWindows only includes windows not already in the expected crunchWindows', () => {
  const result = buildForecast({
    transactions: RENT_TXNS,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 156340,
    horizonDays: 90,
    bufferCents: 100000,
    todayDate: TODAY,
  });
  const expectedDates = new Set(result.crunchWindows.map(w => w.startDate));
  for (const w of result.possibleCrunchWindows) {
    assert.ok(!expectedDates.has(w.startDate), 'possible crunch windows should not duplicate expected ones');
  }
});

test('transfers and credit-card payments excluded from recurring detection', () => {
  const xferTxns = [
    { normalizedMerchant: 'SAVINGS XFER', merchant: 'SAVINGS XFER',
      postedDate: '2026-02-15', amountCents: -50000,
      isTransfer: 1, isCreditCardPayment: 0, isPending: 0, categoryId: null },
    { normalizedMerchant: 'SAVINGS XFER', merchant: 'SAVINGS XFER',
      postedDate: '2026-03-15', amountCents: -50000,
      isTransfer: 1, isCreditCardPayment: 0, isPending: 0, categoryId: null },
  ];
  const result = buildForecast({
    transactions: xferTxns,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  assert.equal(result.recurringItems.length, 0, 'transfers must be excluded from recurring detection');
});
