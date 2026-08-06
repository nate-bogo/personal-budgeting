import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRules } from '../core/rules.mjs';

const catIncome = 1, catDining = 5, catTransfer = 12;

const rules = [
  { id: 1, enabled: 1, priority: 50, method: 'description', matchValue: 'AUTOPAY', targetCategoryId: catTransfer },
  { id: 2, enabled: 1, priority: 100, method: 'merchant-contains', matchValue: 'BLUE BOTTLE', targetCategoryId: catDining },
  { id: 3, enabled: 1, priority: 100, method: 'merchant-exact', matchValue: 'EMPLOYER PAYROLL', targetCategoryId: catIncome },
  { id: 4, enabled: 1, priority: 100, method: 'description', matchValue: 'DIRECT DEPOSIT', targetCategoryId: catIncome },
  { id: 5, enabled: 0, priority: 1, method: 'merchant-contains', matchValue: 'ANYTHING', targetCategoryId: catDining },
];

test('merchant-contains match', () => {
  const result = applyRules(rules, { normalizedMerchant: 'BLUE BOTTLE COFFEE', rawDescription: '', accountId: 1 });
  assert.deepEqual(result, { categoryId: catDining, ruleId: 2 });
});

test('merchant-exact match', () => {
  const result = applyRules(rules, { normalizedMerchant: 'EMPLOYER PAYROLL', rawDescription: '', accountId: 1 });
  assert.deepEqual(result, { categoryId: catIncome, ruleId: 3 });
});

test('description match', () => {
  const result = applyRules(rules, { normalizedMerchant: '', rawDescription: 'DIRECT DEPOSIT PAYROLL', accountId: 1 });
  assert.deepEqual(result, { categoryId: catIncome, ruleId: 4 });
});

test('priority: lower priority number wins', () => {
  // AUTOPAY rule is priority 50, should beat anything at 100
  const result = applyRules(rules, { normalizedMerchant: 'CHASE AUTOPAY', rawDescription: 'CHASE CREDIT CARD AUTOPAY', accountId: 1 });
  assert.deepEqual(result, { categoryId: catTransfer, ruleId: 1 });
});

test('disabled rule is skipped', () => {
  // rule 5 is disabled and would match anything, but it's disabled
  const result = applyRules(rules, { normalizedMerchant: 'ANYTHING AT ALL', rawDescription: '', accountId: 1 });
  assert.equal(result, null);
});

test('no match returns null', () => {
  const result = applyRules(rules, { normalizedMerchant: 'LOCAVORE BISTRO', rawDescription: 'LOCAVORE BISTRO DC', accountId: 1 });
  assert.equal(result, null);
});
