// Pure functions — no I/O, no DB access. Consumes flat transaction rows already joined to
// category name/type by the caller (see api/routes/forecast.mjs).

function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function addDays(dateStr, n) {
  const dt = new Date(parseDate(dateStr) + n * 86400000);
  return dt.toISOString().slice(0, 10);
}

function isSpendable(t) {
  return !t.isTransfer && !t.isCreditCardPayment && (t.amountCents ?? 0) < 0;
}

// Rolling 30-day spend per category vs. the prior 90-day average (as a monthly rate).
// Flags categories moving enough to be worth a callout, and doubles as a naive next-30-day
// projection ("if this month looks like the last 30 days...").
export function computeCategoryTrends(transactions, todayDate, {
  minPctChange = 0.20,
  minDollarFloor = 2000, // $20 — ignore noise on categories too small to matter
} = {}) {
  const recentStart   = addDays(todayDate, -30);
  const baselineStart = addDays(todayDate, -120);
  const baselineEnd   = recentStart;

  const byCategory = new Map();
  for (const t of transactions) {
    if (!isSpendable(t)) continue;
    const key = t.categoryId ?? 'uncategorized';
    if (!byCategory.has(key)) {
      byCategory.set(key, {
        categoryId: t.categoryId ?? null,
        categoryName: t.categoryName ?? 'Uncategorized',
        recentCents: 0,
        baselineCents: 0,
      });
    }
    const bucket = byCategory.get(key);
    const amt = Math.abs(t.amountCents);
    if (t.postedDate > recentStart && t.postedDate <= todayDate) {
      bucket.recentCents += amt;
    } else if (t.postedDate > baselineStart && t.postedDate <= baselineEnd) {
      bucket.baselineCents += amt;
    }
  }

  const trends = [];
  for (const bucket of byCategory.values()) {
    const baselineMonthlyAvgCents = Math.round(bucket.baselineCents / 3);
    const pctChange = baselineMonthlyAvgCents > 0
      ? (bucket.recentCents - baselineMonthlyAvgCents) / baselineMonthlyAvgCents
      : (bucket.recentCents > 0 ? 1 : 0);

    const direction = pctChange > 0.02 ? 'up' : pctChange < -0.02 ? 'down' : 'flat';
    const significant = Math.abs(pctChange) >= minPctChange
      && Math.max(bucket.recentCents, baselineMonthlyAvgCents) >= minDollarFloor;

    trends.push({
      categoryId: bucket.categoryId,
      categoryName: bucket.categoryName,
      recentCents: bucket.recentCents,
      baselineMonthlyAvgCents,
      projectedNextMonthCents: bucket.recentCents,
      pctChange,
      direction,
      significant,
    });
  }

  return trends.sort((a, b) => Math.abs(b.pctChange) - Math.abs(a.pctChange));
}

// Savings rate per full calendar month over the trailing window, plus the trailing average.
export function computeSavingsRateHistory(transactions, todayDate, months = 6) {
  const currentMonth = todayDate.slice(0, 7);
  const byMonth = new Map();

  for (const t of transactions) {
    if (t.isTransfer || t.isCreditCardPayment) continue;
    const month = t.postedDate.slice(0, 7);
    if (month >= currentMonth) continue; // only full months
    if (!byMonth.has(month)) byMonth.set(month, { incomeCents: 0, expenseCents: 0 });
    const bucket = byMonth.get(month);
    if (t.categoryType === 'income' && t.amountCents > 0) bucket.incomeCents += t.amountCents;
    else if (t.categoryType === 'expense' && t.amountCents < 0) bucket.expenseCents += t.amountCents;
  }

  const sortedMonths = [...byMonth.keys()].sort().slice(-months);
  const history = sortedMonths.map(month => {
    const { incomeCents, expenseCents } = byMonth.get(month);
    const savingsCents = incomeCents + expenseCents;
    const savingsRate = incomeCents > 0 ? savingsCents / incomeCents : null;
    return { month, incomeCents, expenseCents, savingsCents, savingsRate };
  });

  const withRate = history.filter(h => h.savingsRate !== null);
  const trailingAvgRate = withRate.length
    ? withRate.reduce((s, h) => s + h.savingsRate, 0) / withRate.length
    : null;

  return { history, trailingAvgRate };
}

// Flags recent outflows that run well above what that merchant typically costs, using the
// merchant's own prior transactions as the baseline (so a $9 coffee and a $900 rent both get
// judged against their own history, not each other's).
export function detectAnomalies(transactions, todayDate, {
  lookbackDays = 30,
  multipleThreshold = 1.75,
  minDollarFloor = 1500, // $15 — ignore small purchases where variance is expected/noisy
} = {}) {
  const windowStart = addDays(todayDate, -lookbackDays);
  const sorted = [...transactions].sort((a, b) => a.postedDate.localeCompare(b.postedDate));

  const anomalies = [];
  const priorByMerchant = new Map();

  for (const t of sorted) {
    const key = t.normalizedMerchant || t.merchant || 'UNKNOWN';
    const prior = priorByMerchant.get(key) ?? [];

    if (isSpendable(t) && t.postedDate > windowStart && t.postedDate <= todayDate && prior.length >= 2) {
      const avgPrior = Math.abs(prior.reduce((s, a) => s + a, 0) / prior.length);
      const amt = Math.abs(t.amountCents);
      const multiple = avgPrior > 0 ? amt / avgPrior : 0;
      if (multiple >= multipleThreshold && (amt - avgPrior) >= minDollarFloor) {
        anomalies.push({
          transactionId: t.id ?? null,
          merchant: t.merchant || key,
          postedDate: t.postedDate,
          amountCents: t.amountCents,
          typicalCents: -Math.round(avgPrior),
          multiple: Math.round(multiple * 10) / 10,
        });
      }
    }

    if (isSpendable(t)) {
      const list = [...prior, t.amountCents].slice(-12); // cap history window per merchant
      priorByMerchant.set(key, list);
    }
  }

  return anomalies.sort((a, b) => b.multiple - a.multiple).slice(0, 10);
}

function fmt(cents) {
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${Math.abs(Math.round(cents / 100)).toLocaleString('en-US')}`;
}

// Combines everything above (plus the forecast's own crunch/discretionary numbers) into a
// ranked list of plain-English callouts. This is the single feed the UI renders as insight cards.
export function buildInsights({
  discretionary,
  crunchWindows = [],
  possibleCrunchWindows = [],
  categoryTrends = [],
  savingsRate = { history: [], trailingAvgRate: null },
  anomalies = [],
  recurringExpenses = [],
} = {}) {
  const insights = [];

  for (const w of crunchWindows) {
    insights.push({
      severity: 'critical',
      category: 'cashflow',
      title: `Cash crunch starting ${w.startDate}`,
      detail: `Balance is projected to dip to ${fmt(w.lowestBalanceCents)}, ${fmt(w.shortfallCents)} below your buffer${w.endDate ? ` until it recovers around ${w.endDate}` : ''}.`,
    });
  }

  if (possibleCrunchWindows.length) {
    insights.push({
      severity: 'warning',
      category: 'cashflow',
      title: `${possibleCrunchWindows.length} possible crunch window${possibleCrunchWindows.length > 1 ? 's' : ''} if variable costs run high`,
      detail: `Worst case around ${possibleCrunchWindows.map(w => w.startDate).join(', ')} — not expected, but within historical range for your variable expenses.`,
    });
  }

  if (discretionary) {
    const { monthlyDiscretionaryCents } = discretionary;
    insights.push({
      severity: monthlyDiscretionaryCents >= 0 ? 'positive' : 'critical',
      category: 'discretionary',
      title: monthlyDiscretionaryCents >= 0
        ? `${fmt(monthlyDiscretionaryCents)}/mo discretionary surplus`
        : `${fmt(monthlyDiscretionaryCents)}/mo shortfall`,
      detail: monthlyDiscretionaryCents >= 0
        ? `Income is outpacing detected recurring costs by ${fmt(monthlyDiscretionaryCents)} a month.`
        : `Detected recurring costs exceed income by ${fmt(-monthlyDiscretionaryCents)} a month — worth a closer look at what's driving it.`,
    });
  }

  const upTrends = categoryTrends.filter(t => t.significant && t.direction === 'up').slice(0, 3);
  for (const t of upTrends) {
    const isNew = t.baselineMonthlyAvgCents === 0;
    insights.push({
      severity: 'warning',
      category: 'trend',
      title: isNew ? `New spend in ${t.categoryName}` : `${t.categoryName} spend is up ${Math.round(t.pctChange * 100)}%`,
      detail: isNew
        ? `${fmt(t.recentCents)} in the last 30 days with no spend in this category over the prior 3 months.`
        : `${fmt(t.recentCents)} in the last 30 days vs. a ${fmt(t.baselineMonthlyAvgCents)}/mo average over the prior 3 months.`,
    });
  }

  const downTrends = categoryTrends.filter(t => t.significant && t.direction === 'down').slice(0, 2);
  for (const t of downTrends) {
    const isZero = t.recentCents === 0;
    insights.push({
      severity: 'positive',
      category: 'trend',
      title: isZero ? `No ${t.categoryName} spend in the last 30 days` : `${t.categoryName} spend is down ${Math.round(Math.abs(t.pctChange) * 100)}%`,
      detail: `${fmt(t.recentCents)} in the last 30 days vs. a ${fmt(t.baselineMonthlyAvgCents)}/mo average over the prior 3 months.`,
    });
  }

  if (savingsRate.trailingAvgRate !== null && savingsRate.history.length) {
    const latest = savingsRate.history[savingsRate.history.length - 1];
    if (latest.savingsRate !== null) {
      const latestPct = Math.round(latest.savingsRate * 100);
      const avgPct = Math.round(savingsRate.trailingAvgRate * 100);
      const delta = latestPct - avgPct;
      insights.push({
        severity: latestPct >= 0 ? 'info' : 'warning',
        category: 'savings',
        title: `${latestPct}% savings rate last month`,
        detail: Math.abs(delta) >= 5
          ? `That's ${delta > 0 ? 'up' : 'down'} from a ${avgPct}% trailing average over the last ${savingsRate.history.length} months.`
          : `In line with your ${avgPct}% trailing average over the last ${savingsRate.history.length} months.`,
      });
    }
  }

  for (const a of anomalies.slice(0, 3)) {
    insights.push({
      severity: 'warning',
      category: 'anomaly',
      title: `Unusual charge at ${a.merchant}`,
      detail: `${fmt(a.amountCents)} on ${a.postedDate} — about ${a.multiple}x this merchant's typical ${fmt(a.typicalCents)}.`,
    });
  }

  if (recurringExpenses.length && discretionary?.monthlyIncomeCents > 0) {
    const top = [...recurringExpenses].sort((a, b) => a.amountCents - b.amountCents)[0];
    const pctOfIncome = Math.round((Math.abs(top.amountCents) / discretionary.monthlyIncomeCents) * 100);
    insights.push({
      severity: 'info',
      category: 'recurring',
      title: `${top.merchant} is your biggest recurring cost`,
      detail: `${fmt(top.amountCents)}/${top.frequency === 'monthly' ? 'mo' : top.frequency} — about ${pctOfIncome}% of monthly income.`,
    });
  }

  const severityRank = { critical: 0, warning: 1, info: 2, positive: 3 };
  return insights.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
}
