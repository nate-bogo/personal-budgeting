import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPatch } from '../api/lib/patch.mjs';

test('buildPatch: omitted fields are not included at all', () => {
  const { sets, params } = buildPatch({ name: 'Rent' }, ['name', 'horizon', 'notes']);
  assert.deepEqual(sets, ['name = ?']);
  assert.deepEqual(params, ['Rent']);
});

test('buildPatch: an explicit null is preserved (clears the column)', () => {
  const { sets, params } = buildPatch({ notes: null }, ['name', 'horizon', 'notes']);
  assert.deepEqual(sets, ['notes = ?']);
  assert.deepEqual(params, [null]);
});

test('buildPatch: this is the regression the goal-edit UI hits — partial body preserves the rest', () => {
  // web/index.html's goal-edit form only sends these four fields; horizon/notes must not appear.
  const body = { name: 'Travel Fund', targetCents: 200000, currentCents: 5000, monthlyTargetCents: 10000 };
  const { sets, params } = buildPatch(body, [
    'name', 'priority', 'targetCents', 'currentCents', 'monthlyTargetCents', 'horizon', 'status', 'notes',
  ]);
  assert.deepEqual(sets, ['name = ?', 'targetCents = ?', 'currentCents = ?', 'monthlyTargetCents = ?']);
  assert.deepEqual(params, ['Travel Fund', 200000, 5000, 10000]);
  assert.ok(!sets.some(s => s.startsWith('horizon')), 'horizon must not be touched');
  assert.ok(!sets.some(s => s.startsWith('notes')), 'notes must not be touched');
});

test('buildPatch: empty body produces no sets', () => {
  const { sets, params } = buildPatch({}, ['name', 'horizon']);
  assert.deepEqual(sets, []);
  assert.deepEqual(params, []);
});

test('buildPatch: transform only runs for present keys', () => {
  let calls = 0;
  const transform = v => { calls++; return v ? 1 : 0; };
  buildPatch({}, [['isPretax', transform]]);
  assert.equal(calls, 0);
  buildPatch({ isPretax: true }, [['isPretax', transform]]);
  assert.equal(calls, 1);
});

test('buildPatch: tri-state transform — this is the live repro from TECH_DEBT.md', () => {
  // PUT /api/accounts/:id/metadata with only {"includeInLiquidBalance":0} must not touch
  // accountSubtype at all, and must bind includeInLiquidBalance as 0 (not null/dropped).
  const fields = [
    'accountSubtype',
    ['includeInLiquidBalance', v => (v === 1 || v === 0 ? v : null)],
  ];
  const { sets, params } = buildPatch({ includeInLiquidBalance: 0 }, fields);
  assert.deepEqual(sets, ['includeInLiquidBalance = ?']);
  assert.deepEqual(params, [0]);
});

test('buildPatch: preserves insertion order of the fields array, not body key order', () => {
  const { sets, params } = buildPatch({ b: 2, a: 1 }, ['a', 'b']);
  assert.deepEqual(sets, ['a = ?', 'b = ?']);
  assert.deepEqual(params, [1, 2]);
});
