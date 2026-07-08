// rules must already be sorted by priority ASC, id ASC (first match wins)
export function applyRules(rules, txn) {
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (matchesRule(rule, txn)) {
      return { categoryId: rule.targetCategoryId, ruleId: rule.id };
    }
  }
  return null;
}

function matchesRule(rule, txn) {
  const mv = rule.matchValue;
  switch (rule.method) {
    case 'merchant-exact':
      return (txn.normalizedMerchant ?? '') === mv.toUpperCase();
    case 'merchant-contains':
      return (txn.normalizedMerchant ?? '').includes(mv.toUpperCase());
    case 'description':
      return (txn.rawDescription ?? '').toLowerCase().includes(mv.toLowerCase());
    case 'amount':
      return txn.amountCents === parseInt(mv, 10);
    case 'account':
      return String(txn.accountId) === String(mv);
    default:
      return false;
  }
}
