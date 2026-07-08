import { Router } from 'express';
import db from '../db.mjs';
import { buildForecast } from '../../core/forecast.mjs';

const router = Router();

router.get('/forecast', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);

  const settings = db.prepare('SELECT key, value FROM settings').all();
  const S = Object.fromEntries(settings.map(r => [r.key, r.value]));

  const horizonDays = parseInt(req.query.days ?? S['forecast.horizonDays'] ?? '90', 10);
  const bufferCents = parseInt(S['buffer.starterCents'] ?? '100000', 10);

  const transactions = db.prepare(`
    SELECT normalizedMerchant, merchant, amountCents, postedDate,
           categoryId, isTransfer, isCreditCardPayment, isPending
    FROM transactions
    WHERE postedDate >= date(?, '-180 days')
      AND isTransfer = 0
      AND isCreditCardPayment = 0
    ORDER BY postedDate ASC
  `).all(today);

  const obligations = db.prepare(`
    SELECT id, name, date, typicalCents, linkedGoalId, source, confirmed
    FROM obligations
    WHERE date >= ?
    ORDER BY date ASC
  `).all(today);

  const balanceRow = db.prepare(`
    SELECT COALESCE(SUM(lastKnownBalanceCents), 0) AS total
    FROM accounts WHERE accountType = 'asset'
  `).get();

  const payDateRows = db.prepare(
    `SELECT date FROM pay_dates WHERE date > ? ORDER BY date ASC`
  ).all(today);

  const result = buildForecast({
    transactions,
    paycheckConfig: {
      anchorDate:  S['paycheck.anchorDate'] ?? today,
      amountCents: parseInt(S['paycheck.amountCents'] ?? '0', 10),
      periodDays:  parseInt(S['paycheck.periodDays']  ?? '14', 10),
    },
    officialPayDates: payDateRows.map(r => r.date),
    obligations,
    currentBalanceCents: balanceRow.total,
    horizonDays,
    bufferCents,
    todayDate: today,
  });

  db.prepare(`
    INSERT INTO forecast_snapshots (discretionaryMonthlyCents, payloadJSON)
    VALUES (?, ?)
  `).run(result.discretionary.monthlyDiscretionaryCents, JSON.stringify(result));

  res.json(result);
});

export default router;
