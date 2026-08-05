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

// ── Pinned discretionary values ──
//
// Nothing previously asserted a concrete monthlyDiscretionaryCents (see BACKLOG / project
// history) — test/waterfall.test.mjs just hardcodes a discretionary figure as an *input*.
// These pin the actual formula down so a regression here is caught rather than silently
// changing every downstream ETA and Safe to Spend figure.
//
// Both RENT_TXNS (monthly, exactly 30 days apart, $1,200) and WF_TXNS (biweekly, exactly 14
// days apart, $87.50) recur at a perfectly regular interval with a constant amount, so their
// per-item monthly amortization (amount * 30.44 / intervalDays) works out to an exact integer:
//   rent:  120000 * 30.44 / 30 = 121760  →  WF: 8750 * 30.44 / 14 = 19025
// Income is amortized the same way, directly from PAYCHECK_CONFIG ($2,400 biweekly) rather than
// occurrence-counting projectedPaychecks within the 90-day horizon (that used to catch 6 of them
// for this specific anchor date, giving round(6 * 240000 / (90/30.44)) = 487040 — a figure that
// depends on where the horizon boundary happens to fall, not on the paycheck's actual cadence):
//   monthlyIncomeCents = round(240000 * 30.44 / 14) = 521829

test('monthlyDiscretionaryCents is pinned for a known rent + groceries scenario', () => {
  const result = buildForecast({
    transactions: [...RENT_TXNS, ...WF_TXNS],
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  const d = result.discretionary;
  assert.equal(d.monthlyIncomeCents, 521829);
  assert.equal(d.monthlyCommittedCents, -140785);       // -(121760 + 19025)
  assert.equal(d.monthlyObligationsCents, 0);
  assert.equal(d.monthlyDiscretionaryCents, 381044);     // 521829 - 140785
});

test('monthlyIncomeCents is stable across horizon length — the bug this amortization fixes', () => {
  // Before amortizing income the same way expenses are, this figure swung by ~±7% depending on
  // how many paychecks a given horizon happened to catch (see TECH_DEBT.md). A 97-day horizon
  // still catches only 6 paychecks 07-11..09-19 the same as 90 days would with this anchor, so
  // pin two different horizons and confirm the *rate* — not the day count — drives the number.
  const base = { transactions: [], paycheckConfig: PAYCHECK_CONFIG, obligations: [],
    currentBalanceCents: 500000, bufferCents: BUFFER, todayDate: TODAY };
  const r90  = buildForecast({ ...base, horizonDays: 90  });
  const r97  = buildForecast({ ...base, horizonDays: 97  });
  const r180 = buildForecast({ ...base, horizonDays: 180 });
  assert.equal(r90.discretionary.monthlyIncomeCents, 521829);
  assert.equal(r97.discretionary.monthlyIncomeCents, 521829);
  assert.equal(r180.discretionary.monthlyIncomeCents, 521829);
});

test('obligations reduce monthlyDiscretionaryCents, amortized over the horizon', () => {
  const result = buildForecast({
    transactions: [...RENT_TXNS, ...WF_TXNS],
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [
      { id: 1, name: 'Car registration', date: '2026-07-15', typicalCents: 90000, source: 'manual', confirmed: 1 },
    ],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  const d = result.discretionary;
  // 90000 / (90/30.44) = 30440 — a single dated obligation, amortized like income is.
  assert.equal(d.monthlyObligationsCents, -30440);
  assert.equal(d.monthlyDiscretionaryCents, 350604);     // 521829 - 140785 - 30440
});

test('a merchant that is both an obligation and a detected recurring item is counted once', () => {
  const result = buildForecast({
    transactions: RENT_TXNS,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [
      { id: 1, name: 'RENT PAYMENT', date: '2026-07-15', typicalCents: 120000, source: 'manual', confirmed: 1 },
    ],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  const d = result.discretionary;
  // Rent is suppressed from monthlyCommittedCents because an obligation with the same
  // normalized name exists — if it weren't, this would double-count the same real cost.
  assert.equal(d.monthlyCommittedCents, 0);
  assert.equal(d.monthlyObligationsCents, -40587);        // 120000 / (90/30.44), rounded
  assert.equal(d.monthlyDiscretionaryCents, 481242);       // 521829 + 0 - 40587

  // And the timeline must not carry a duplicate 'recurring' event for the same merchant.
  const day = result.timeline.find(d => d.date === '2026-07-15');
  const recurringHit = day?.events.find(e => e.source === 'recurring' && e.merchant === 'RENT PAYMENT');
  assert.ok(!recurringHit, 'rent should not also appear as a recurring-sourced event once it is an obligation');
});

test('quarterly recurring item is detected and amortized into monthly committed', () => {
  const txns = makeTxns('CAR INSURANCE PREMIUM', ['2026-01-01', '2026-04-02'], -30000);
  const result = buildForecast({
    transactions: txns,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  const item = result.recurringItems.find(r => r.merchant === 'CAR INSURANCE PREMIUM');
  assert.ok(item, 'quarterly item should be detected as recurring');
  assert.equal(item.frequency, 'quarterly');
  assert.equal(item.intervalDays, 91);
  // 30000 * 30.44 / 91 = 10035.16..., previously this was silently dropped entirely
  // (frequency buckets stopped at 'monthly').
  assert.equal(result.discretionary.monthlyCommittedCents, -10035);
});

test('annual recurring item is detected and amortized into monthly committed', () => {
  const txns = makeTxns('ANNUAL MEMBERSHIP DUES', ['2025-01-01', '2026-01-01'], -60000);
  const result = buildForecast({
    transactions: txns,
    paycheckConfig: PAYCHECK_CONFIG,
    obligations: [],
    currentBalanceCents: 500000,
    horizonDays: 90,
    bufferCents: BUFFER,
    todayDate: TODAY,
  });
  const item = result.recurringItems.find(r => r.merchant === 'ANNUAL MEMBERSHIP DUES');
  assert.ok(item, 'annual item should be detected as recurring');
  assert.equal(item.frequency, 'annual');
  assert.equal(item.intervalDays, 365);
  // 60000 * 30.44 / 365 = 5003.83..., previously invisible to the discretionary number
  // regardless of forecast horizon since it would never be re-classified as any other bucket.
  assert.equal(result.discretionary.monthlyCommittedCents, -5004);
});
