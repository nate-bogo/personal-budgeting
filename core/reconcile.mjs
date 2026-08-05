// Pure function — no I/O, no DB access.
import { isSpendEligible } from './spend.mjs';

function normalizeName(s) {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
}

function dayDiff(a, b) {
  const parse = s => { const [y,m,d] = s.split('-').map(Number); return Date.UTC(y,m-1,d); };
  return Math.abs((parse(b) - parse(a)) / 86400000);
}

/**
 * Match obligations to transactions by normalized merchant name + same month.
 * Picks the transaction closest in date to the obligation date.
 * Never assigns the same transaction to two obligations.
 *
 * @param {Array} obligations  — rows from the obligations table (must include id, name, date, categoryId)
 * @param {Array} transactions — rows from the transactions table (must include id, postedDate,
 *                               amountCents, merchant, rawDescription, isTransfer,
 *                               isCreditCardPayment, obligationId)
 * @returns {Array<{obligationId, transactionId, categoryId}>}
 */
export function matchObligations(obligations, transactions) {
  // Seed already-claimed transaction IDs from prior manual/auto links
  const claimed = new Set(
    transactions.filter(t => t.obligationId != null).map(t => t.id)
  );

  const matches = [];

  for (const ob of obligations) {
    const obMonth = ob.date.slice(0, 7);
    const obNorm  = normalizeName(ob.name);
    if (obNorm.length < 3) continue; // too short to match safely

    const candidates = transactions.filter(t => {
      if (claimed.has(t.id))           return false;
      if (!isSpendEligible(t))         return false; // excludes transfers + credit-card payments
      if ((t.amountCents ?? 0) >= 0)   return false; // must be outflow
      if (t.postedDate.slice(0, 7) !== obMonth) return false;

      const tNorm = normalizeName(t.merchant ?? t.rawDescription ?? '');
      if (tNorm.length < 3) return false;
      return tNorm.includes(obNorm) || obNorm.includes(tNorm);
    });

    if (!candidates.length) continue;

    candidates.sort((a, b) => dayDiff(a.postedDate, ob.date) - dayDiff(b.postedDate, ob.date));
    const best = candidates[0];

    matches.push({
      obligationId:  ob.id,
      transactionId: best.id,
      categoryId:    ob.categoryId ?? null,
    });

    claimed.add(best.id);
  }

  return matches;
}
