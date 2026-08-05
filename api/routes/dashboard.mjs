import { Router } from 'express';
import db from '../db.mjs';
import { getPlanningState } from '../services/planning.mjs';

const router = Router();

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

router.get('/dashboard', (req, res) => {
  if (req.query.week) return handleWeek(req, res);
  return handleMonth(req, res);
});

function handleMonth(req, res) {
  const period = req.query.period ?? todayPeriod();
  if (!/^\d{4}-\d{2}$/.test(period)) {
    return res.status(400).json({ error: 'period must be YYYY-MM' });
  }

  const counts = getCounts();
  const accounts = getAccounts();

  const incomeCents = db.prepare(`
    SELECT COALESCE(SUM(t.amountCents), 0) AS total
    FROM transactions t JOIN categories c ON c.id = t.categoryId
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND c.type='income' AND substr(t.postedDate,1,7)=?
  `).get(period).total;

  const expenseCents = db.prepare(`
    SELECT COALESCE(SUM(t.amountCents), 0) AS total
    FROM transactions t JOIN categories c ON c.id = t.categoryId
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND c.type='expense' AND substr(t.postedDate,1,7)=?
  `).get(period).total;

  // Obligations due this period with no matched transaction — add as projected expenses
  const unmatchedObligationCents = db.prepare(`
    SELECT COALESCE(SUM(typicalCents), 0) AS total
    FROM obligations
    WHERE substr(date,1,7)=?
      AND typicalCents IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.obligationId = obligations.id)
  `).get(period).total;

  const uncategorizedCents = db.prepare(`
    SELECT COALESCE(SUM(t.amountCents), 0) AS total
    FROM transactions t
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND t.categoryId IS NULL AND t.amountCents < 0
      AND substr(t.postedDate,1,7)=?
  `).get(period).total;

  const categoryBreakdown = db.prepare(`
    SELECT c.id AS categoryId, c.name AS categoryName, c.type AS categoryType,
           COALESCE(SUM(t.amountCents), 0) AS totalCents, COUNT(*) AS txnCount
    FROM transactions t JOIN categories c ON c.id = t.categoryId
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND substr(t.postedDate,1,7)=?
    GROUP BY t.categoryId ORDER BY c.type ASC, totalCents ASC
  `).all(period);

  const trend = db.prepare(`
    SELECT substr(t.postedDate,1,7) AS month,
      COALESCE(SUM(CASE WHEN c.type='income'  THEN t.amountCents ELSE 0 END), 0) AS incomeCents,
      COALESCE(SUM(CASE WHEN c.type='expense' THEN t.amountCents ELSE 0 END), 0) AS expenseCents
    FROM transactions t JOIN categories c ON c.id = t.categoryId
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND substr(t.postedDate,1,7) BETWEEN ? AND ?
    GROUP BY month ORDER BY month ASC
  `).all(monthOffset(period, -5), period);

  const totalExpenseCents = expenseCents - unmatchedObligationCents;
  const { safeToSpend, dataFreshness } = getPlanningState();
  res.json({
    mode: 'month', period,
    counts, accountBalances: accounts,
    incomeCents,
    expenseCents: totalExpenseCents,
    txnExpenseCents: expenseCents,
    unmatchedObligationCents,
    uncategorizedCents,
    // uncategorizedCents is already a negative (outflow) figure, folded in here so Net isn't
    // overstated by whatever's sitting in the review backlog — both incomeCents/expenseCents
    // above are JOIN categories, which silently excludes anything not yet categorized. Still
    // reported separately above so the UI can show how much of Net is unreviewed.
    discretionaryCents: incomeCents + totalExpenseCents + uncategorizedCents,
    categoryBreakdown, trend,
    earliestPeriod: getEarliestPeriod(),
    safeToSpend,
    dataFreshness,
  });
}

function handleWeek(req, res) {
  const weekStart = req.query.week;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) {
    return res.status(400).json({ error: 'week must be YYYY-MM-DD (Monday)' });
  }
  const weekEnd = addDays(weekStart, 6);

  const counts    = getCounts();
  const accounts  = getAccounts();

  const incomeCents = db.prepare(`
    SELECT COALESCE(SUM(t.amountCents), 0) AS total
    FROM transactions t JOIN categories c ON c.id = t.categoryId
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND c.type='income' AND t.postedDate BETWEEN ? AND ?
  `).get(weekStart, weekEnd).total;

  const expenseCents = db.prepare(`
    SELECT COALESCE(SUM(t.amountCents), 0) AS total
    FROM transactions t JOIN categories c ON c.id = t.categoryId
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND c.type='expense' AND t.postedDate BETWEEN ? AND ?
  `).get(weekStart, weekEnd).total;

  // Obligations due this week with no matched transaction — add as projected expenses.
  // Month mode has always done this (see handleMonth above); week mode silently didn't,
  // so the two modes' "Net" figures could disagree for no reason a user could see.
  const unmatchedObligationCents = db.prepare(`
    SELECT COALESCE(SUM(typicalCents), 0) AS total
    FROM obligations
    WHERE date BETWEEN ? AND ?
      AND typicalCents IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.obligationId = obligations.id)
  `).get(weekStart, weekEnd).total;

  const uncategorizedCents = db.prepare(`
    SELECT COALESCE(SUM(t.amountCents), 0) AS total
    FROM transactions t
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND t.categoryId IS NULL AND t.amountCents < 0
      AND t.postedDate BETWEEN ? AND ?
  `).get(weekStart, weekEnd).total;

  const categoryBreakdown = db.prepare(`
    SELECT c.id AS categoryId, c.name AS categoryName, c.type AS categoryType,
           COALESCE(SUM(t.amountCents), 0) AS totalCents, COUNT(*) AS txnCount
    FROM transactions t JOIN categories c ON c.id = t.categoryId
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND t.postedDate BETWEEN ? AND ?
    GROUP BY t.categoryId ORDER BY c.type ASC, totalCents ASC
  `).all(weekStart, weekEnd);

  // Last 8 weeks for trend
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const mon = addDays(weekStart, -i * 7);
    weeks.push({ weekStart: mon, weekEnd: addDays(mon, 6) });
  }

  const dayRows = db.prepare(`
    SELECT t.postedDate,
      COALESCE(SUM(CASE WHEN c.type='income'  THEN t.amountCents ELSE 0 END), 0) AS incomeCents,
      COALESCE(SUM(CASE WHEN c.type='expense' THEN t.amountCents ELSE 0 END), 0) AS expenseCents
    FROM transactions t JOIN categories c ON c.id = t.categoryId
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      AND t.postedDate BETWEEN ? AND ?
    GROUP BY t.postedDate
  `).all(weeks[0].weekStart, weeks[7].weekEnd);

  const trend = weeks.map(w => {
    const days = dayRows.filter(r => r.postedDate >= w.weekStart && r.postedDate <= w.weekEnd);
    return {
      weekStart: w.weekStart,
      weekEnd:   w.weekEnd,
      incomeCents:  days.reduce((s, r) => s + r.incomeCents,  0),
      expenseCents: days.reduce((s, r) => s + r.expenseCents, 0),
    };
  });

  const totalExpenseCents = expenseCents - unmatchedObligationCents;
  const { safeToSpend, dataFreshness } = getPlanningState();
  res.json({
    mode: 'week', period: weekStart, weekStart, weekEnd,
    counts, accountBalances: accounts,
    incomeCents,
    expenseCents: totalExpenseCents,
    txnExpenseCents: expenseCents,
    unmatchedObligationCents,
    uncategorizedCents,
    // See handleMonth above — folded in so Net isn't overstated by the review backlog, still
    // reported separately so the UI can show how much of Net is unreviewed.
    discretionaryCents: incomeCents + totalExpenseCents + uncategorizedCents,
    categoryBreakdown, trend,
    earliestPeriod: getEarliestPeriod(),
    safeToSpend,
    dataFreshness,
  });
}

function getEarliestPeriod() {
  const row = db.prepare('SELECT MIN(postedDate) AS earliest FROM transactions').get();
  if (!row?.earliest) return null;
  return row.earliest.slice(0, 7); // YYYY-MM
}

function getCounts() {
  return {
    total:       db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n,
    needsReview: db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE reviewStatus='needsReview'").get().n,
  };
}

function getAccounts() {
  return db.prepare(`
    SELECT id, COALESCE(nickname, name) AS name, accountType, lastFour, lastKnownBalanceCents
    FROM accounts WHERE isHidden=0 ORDER BY accountType, COALESCE(nickname, name)
  `).all();
}

function todayPeriod() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`;
}

function monthOffset(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export default router;
