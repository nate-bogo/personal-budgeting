import { Router } from 'express';
import db from '../db.mjs';
import { buildForecast } from '../../core/forecast.mjs';
import { computeCategoryTrends, computeSavingsRateHistory, detectAnomalies, buildInsights } from '../../core/insights.mjs';

const router = Router();

router.get('/forecast', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);

  const settings = db.prepare('SELECT key, value FROM settings').all();
  const S = Object.fromEntries(settings.map(r => [r.key, r.value]));

  const horizonDays = parseInt(req.query.days ?? S['forecast.horizonDays'] ?? '90', 10);
  const bufferCents = parseInt(S['buffer.starterCents'] ?? '100000', 10);

  // 180-day lookback: recurring detection wants ~6mo of history; trend/savings-rate/anomaly
  // analysis only look back 120 days, so this single query covers all of it.
  const recurringTxns = db.prepare(`
    SELECT normalizedMerchant, merchant, amountCents, postedDate,
           categoryId, isTransfer, isCreditCardPayment, isPending
    FROM transactions
    WHERE postedDate >= date(?, '-180 days')
      AND isTransfer = 0
      AND isCreditCardPayment = 0
    ORDER BY postedDate ASC
  `).all(today);

  // Insights need category name/type and unfiltered transfer/CC-payment flags (savings rate and
  // anomaly detection both need to see — and then exclude — those rows themselves).
  const insightTxns = db.prepare(`
    SELECT t.id, t.normalizedMerchant, t.merchant, t.amountCents, t.postedDate,
           t.categoryId, t.isTransfer, t.isCreditCardPayment, t.isPending,
           c.name AS categoryName, c.type AS categoryType
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.categoryId
    WHERE t.postedDate >= date(?, '-180 days')
    ORDER BY t.postedDate ASC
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
    transactions: recurringTxns,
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

  const categoryTrends = computeCategoryTrends(insightTxns, today);
  const savingsRate    = computeSavingsRateHistory(insightTxns, today, 6);
  const anomalies      = detectAnomalies(insightTxns, today);

  const insights = buildInsights({
    discretionary: result.discretionary,
    crunchWindows: result.crunchWindows,
    possibleCrunchWindows: result.possibleCrunchWindows,
    categoryTrends,
    savingsRate,
    anomalies,
    recurringExpenses: result.recurringExpenses,
  });

  const payload = { ...result, categoryTrends, savingsRate, anomalies, insights };

  db.prepare(`
    INSERT INTO forecast_snapshots (discretionaryMonthlyCents, payloadJSON)
    VALUES (?, ?)
  `).run(result.discretionary.monthlyDiscretionaryCents, JSON.stringify(payload));

  res.json(payload);
});

export default router;
