import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runWaterfall, whatIf } from '../core/waterfall.mjs';

const DISC = 332520; // ~$3,325/mo discretionary

const BASE_GOALS = [
  { id: 1, name: 'Starter Buffer',  type: 'buffer',    priority: 1, targetCents: 100000,  currentCents: 156340, monthlyTargetCents: null,  status: 'active' },
  { id: 2, name: 'Emergency Fund',  type: 'emergency', priority: 2, targetCents: 1200000, currentCents: 0,      monthlyTargetCents: null,  status: 'active' },
  { id: 3, name: 'Travel Fund',     type: 'sinking',   priority: 3, targetCents: 200000,  currentCents: 0,      monthlyTargetCents: 10000, status: 'active' },
  { id: 4, name: '457b Retirement', type: 'retirement',priority: 4, targetCents: null,    currentCents: 0,      monthlyTargetCents: 15000, status: 'active' },
];

const DEBTS = [
  { id: 1, name: 'Student Loan A', balanceCents: 1800000, aprBasisPoints: 650, minPaymentCents: 25000 },
  { id: 2, name: 'Student Loan B', balanceCents:  500000, aprBasisPoints: 450, minPaymentCents: 10000 },
];

test('already-funded buffer goal gets 0 allocation', () => {
  const result = runWaterfall({ goals: BASE_GOALS, debts: [], discretionaryCents: DISC });
  const buf = result.allocations.find(a => a.name === 'Starter Buffer');
  assert.ok(buf,                         'buffer should appear in allocations');
  assert.equal(buf.allocatedCents, 0,    'already-funded buffer gets $0');
  assert.equal(buf.etaMonths,      0,    'ETA = 0 means already funded');
});

test('emergency fund receives all discretionary after funded buffer', () => {
  const result = runWaterfall({ goals: BASE_GOALS, debts: [], discretionaryCents: DISC });
  const ef = result.allocations.find(a => a.name === 'Emergency Fund');
  assert.equal(ef.allocatedCents, DISC, 'emergency gets all discretionary');
  assert.equal(result.remainingCents, 0, 'nothing left after emergency');
});

test('emergency fund ETA computed correctly', () => {
  const result = runWaterfall({ goals: BASE_GOALS, debts: [], discretionaryCents: DISC });
  const ef = result.allocations.find(a => a.name === 'Emergency Fund');
  // ceil(1200000 / 332520) = ceil(3.609) = 4
  assert.equal(ef.etaMonths, 4);
});

test('high-APR debt (above 6%) placed at level 3', () => {
  const goals = [
    { id: 1, name: 'Buffer',         type: 'buffer',    priority: 1, targetCents: 100000,  currentCents: 200000, monthlyTargetCents: null, status: 'active' },
    { id: 2, name: 'Emergency Fund', type: 'emergency', priority: 2, targetCents: 100000,  currentCents: 100000, monthlyTargetCents: null, status: 'active' },
  ];
  const result = runWaterfall({ goals, debts: [DEBTS[0]], discretionaryCents: DISC, aprThresholdBasisPoints: 600 });
  const loan = result.allocations.find(a => a.name === 'Student Loan A');
  assert.ok(loan,                          'high-APR loan should be in waterfall');
  assert.equal(loan.allocatedCents, DISC,  'gets all remaining after funded levels 1+2');
});

test('low-APR debt (below 6%) not placed in waterfall', () => {
  const result = runWaterfall({ goals: [], debts: [DEBTS[1]], discretionaryCents: DISC, aprThresholdBasisPoints: 600 });
  const loan = result.allocations.find(a => a.name === 'Student Loan B');
  assert.ok(!loan, 'low-APR loan should not appear in waterfall allocation');
});

test('sinking goal capped at monthlyTargetCents', () => {
  const goals = [
    { id: 1, name: 'Buffer',         type: 'buffer',    priority: 1, targetCents: 100000, currentCents: 200000, monthlyTargetCents: null,  status: 'active' },
    { id: 2, name: 'Emergency Fund', type: 'emergency', priority: 2, targetCents: 100000, currentCents: 100000, monthlyTargetCents: null,  status: 'active' },
    { id: 3, name: 'Travel Fund',    type: 'sinking',   priority: 3, targetCents: 200000, currentCents: 0,      monthlyTargetCents: 10000, status: 'active' },
  ];
  const result = runWaterfall({ goals, debts: [], discretionaryCents: DISC });
  const travel = result.allocations.find(a => a.name === 'Travel Fund');
  assert.ok(travel,                          'travel fund should appear');
  assert.equal(travel.allocatedCents, 10000, 'capped at monthlyTargetCents $100');
  assert.equal(travel.etaMonths, 20,         'ceil(200000/10000) = 20 months');
});

test('inactive goals are excluded', () => {
  const goals = [
    { id: 5, name: 'Paused Goal', type: 'sinking', priority: 1, targetCents: 50000, currentCents: 0, monthlyTargetCents: 5000, status: 'paused' },
  ];
  const result = runWaterfall({ goals, debts: [], discretionaryCents: DISC });
  const paused = result.allocations.find(a => a.name === 'Paused Goal');
  assert.ok(!paused, 'inactive goal should not appear in waterfall');
});

test('what-if: diverting money to sinking goal increases emergency ETA', () => {
  const result = runWaterfall({ goals: BASE_GOALS, debts: [], discretionaryCents: DISC });
  const efBase = result.allocations.find(a => a.name === 'Emergency Fund');
  assert.equal(efBase.etaMonths, 4, 'base: emergency ETA = 4 months');

  const wi = whatIf({
    goals: BASE_GOALS,
    debts: [],
    discretionaryCents: DISC,
    aprThresholdBasisPoints: 600,
    goalId: 3,
    newMonthlyTargetCents: 50000, // $500/mo to travel
  });

  const efWi = wi.allocations.find(a => a.name === 'Emergency Fund');
  const tvWi = wi.allocations.find(a => a.name === 'Travel Fund');

  assert.ok(efWi.etaMonths > efBase.etaMonths, 'emergency ETA grows when money diverted to travel');
  // Remaining for emergency = 332520 - 50000 = 282520 → ceil(1200000/282520) = 5
  assert.equal(efWi.etaMonths, 5);

  assert.equal(tvWi.allocatedCents, 50000, 'travel gets the locked $500/mo');
  // ETA = ceil(200000/50000) = 4
  assert.equal(tvWi.etaMonths, 4);
});
