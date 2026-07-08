import test from 'node:test';
import assert from 'node:assert/strict';
import { getMachineUpdates } from '../core/dedup.mjs';

const base = {
  postedDate: '2026-06-10',
  amountCents: -875,
  merchant: 'COFFEE SHOP',
  normalizedMerchant: 'COFFEE SHOP',
  rawDescription: 'COFFEE SHOP DC',
  isPending: 0,
  categoryId: 5,
  reviewStatus: 'approved',
};

test('no diff returns null', () => {
  const incoming = {
    postedDate: '2026-06-10', amountCents: -875,
    merchant: 'COFFEE SHOP', rawDescription: 'COFFEE SHOP DC', isPending: false,
  };
  assert.equal(getMachineUpdates(base, incoming, 'COFFEE SHOP'), null);
});

test('postedDate change detected', () => {
  const incoming = { ...base, postedDate: '2026-06-11', isPending: false };
  const result = getMachineUpdates(base, incoming, 'COFFEE SHOP');
  assert.ok(result);
  assert.equal(result.postedDate, '2026-06-11');
});

test('amountCents change detected', () => {
  const incoming = { ...base, amountCents: -900, isPending: false };
  const result = getMachineUpdates(base, incoming, 'COFFEE SHOP');
  assert.ok(result);
  assert.equal(result.amountCents, -900);
});

test('pending flag: no change when both resolve to same integer', () => {
  // existing.isPending=1, incoming.isPending=true → incomingPending=1 → no diff
  const result = getMachineUpdates({ ...base, isPending: 1 }, { ...base, isPending: true }, 'COFFEE SHOP');
  assert.equal(result, null);
});

test('pending flag: change detected when 0→true', () => {
  const result = getMachineUpdates({ ...base, isPending: 0 }, { ...base, isPending: true }, 'COFFEE SHOP');
  assert.ok(result);
  assert.equal(result.isPending, 1);
});

test('user-owned fields are absent from updates', () => {
  const incoming = { ...base, amountCents: -999, isPending: false };
  const result = getMachineUpdates(base, incoming, 'COFFEE SHOP');
  assert.ok(result);
  assert.ok(!('categoryId' in result));
  assert.ok(!('reviewStatus' in result));
});

test('rawImportData included when something changed', () => {
  const incoming = { ...base, amountCents: -999, isPending: false };
  const result = getMachineUpdates(base, incoming, 'COFFEE SHOP');
  assert.ok('rawImportData' in result);
  assert.deepEqual(JSON.parse(result.rawImportData), incoming);
});
