import { Router } from 'express';
import db from '../db.mjs';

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

  // Estimate paycheck amount from recent actual income transactions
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

  const result = [];
  for (let i = 0; i < payDates.length - 1 && result.length < periods; i++) {
    const start = payDates[i];
    const end   = payDates[i + 1];

    const periodObs = obligations.filter(ob => ob.date >= start && ob.date < end);
    const obligationTotalCents = periodObs.reduce((s, ob) => s + (ob.typicalCents ?? 0), 0);

    let actual = null;
    if (end <= today) {
      const row = db.prepare(`
        SELECT
          SUM(CASE WHEN t.amountCents > 0 AND c.type='income' THEN t.amountCents ELSE 0 END) AS incomeCents,
          SUM(CASE WHEN t.amountCents < 0 AND c.type='expense' AND t.isTransfer=0 AND t.isCreditCardPayment=0
                   THEN t.amountCents ELSE 0 END) AS expenseCents,
          COUNT(*) AS txnCount
        FROM transactions t
        LEFT JOIN categories c ON c.id = t.categoryId
        WHERE t.postedDate >= ? AND t.postedDate < ?
      `).get(start, end);

      actual = {
        incomeCents:  row?.incomeCents  ?? 0,
        expenseCents: row?.expenseCents ?? 0,
        netCents:     (row?.incomeCents ?? 0) + (row?.expenseCents ?? 0),
        txnCount:     row?.txnCount ?? 0,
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
