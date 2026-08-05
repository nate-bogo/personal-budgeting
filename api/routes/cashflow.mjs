import { Router } from 'express';
import db from '../db.mjs';
import { isSpendEligible } from '../../core/spend.mjs';

const router = Router();

// GET /api/cashflow?periods=8
// Returns pay-period-based cash flow: paycheck in, obligations out, net per period.
router.get('/cashflow', (req, res) => {
  const periods = Math.min(parseInt(req.query.periods ?? '8', 10), 24);
  const today   = new Date().toISOString().slice(0, 10);

  // Start ~1 period back so the view is weighted toward the future
  const payDates = db.prepare(`
    SELECT date FROM pay_dates
    WHERE date >= date(?, '-28 days')
    ORDER BY date ASC
    LIMIT ?
  `).all(today, periods + 4).map(r => r.date);

  if (payDates.length < 2) {
    return res.json({ periods: [], paycheckCents: null, message: 'No pay dates loaded' });
  }

  // Estimate paycheck amount from recent actual income transactions. Only excludes transfers,
  // not the full SPEND_FILTER_SQL pair (core/spend.mjs) — isCreditCardPayment marks the payer
  // side of a card payment, which is never categorized as income, so it's not a relevant filter
  // here the way it is for spend totals.
  const incomeEst = db.prepare(`
    SELECT AVG(amountCents) AS avg, COUNT(*) AS cnt
    FROM transactions t
    JOIN categories c ON c.id = t.categoryId
    WHERE c.type = 'income'
      AND t.isTransfer = 0
      AND t.amountCents > 0
      AND t.postedDate >= date(?, '-120 days')
  `).get(today);

  const paycheckCents = incomeEst?.cnt >= 2 ? Math.round(incomeEst.avg) : null;

  // Load obligations, deduplicating by name+date to handle accidental duplicates
  const rawObs = db.prepare(`
    SELECT name, date, typicalCents FROM obligations
    WHERE date >= date(?, '-28 days')
    ORDER BY date ASC
  `).all(today);
  const _seen = new Set();
  const obligations = rawObs.filter(ob => {
    const k = ob.name + '|' + ob.date;
    if (_seen.has(k)) return false;
    _seen.add(k);
    return true;
  });

  // Pull every transaction that could fall inside a past period in one query, then bucket
  // in JS below — avoids a separate query per pay period.
  const rangeEnd = payDates[payDates.length - 1] < today ? payDates[payDates.length - 1] : today;
  const actualTxns = db.prepare(`
    SELECT t.postedDate, t.amountCents, t.isTransfer, t.isCreditCardPayment, c.type AS catType
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.categoryId
    WHERE t.postedDate >= ? AND t.postedDate < ?
  `).all(payDates[0], rangeEnd);

  const result = [];
  for (let i = 0; i < payDates.length - 1 && result.length < periods; i++) {
    const start = payDates[i];
    const end   = payDates[i + 1];

    const periodObs = obligations.filter(ob => ob.date >= start && ob.date < end);
    const obligationTotalCents = periodObs.reduce((s, ob) => s + (ob.typicalCents ?? 0), 0);

    let actual = null;
    if (end <= today) {
      let incomeCents = 0, expenseCents = 0, txnCount = 0;
      for (const t of actualTxns) {
        if (t.postedDate < start || t.postedDate >= end) continue;
        txnCount++;
        if (t.amountCents > 0 && t.catType === 'income') incomeCents += t.amountCents;
        else if (t.amountCents < 0 && t.catType === 'expense' && isSpendEligible(t)) {
          expenseCents += t.amountCents;
        }
      }

      actual = {
        incomeCents,
        expenseCents,
        netCents:     incomeCents + expenseCents,
        txnCount,
      };
    }

    result.push({
      periodStart:          start,
      periodEnd:            end,
      isFuture:             start >= today,
      paycheckCents,
      obligations:          periodObs,
      obligationTotalCents,
      projectedNetCents:    paycheckCents != null ? paycheckCents - obligationTotalCents : null,
      actual,
    });
  }

  res.json({ periods: result, paycheckCents });
});

export default router;
