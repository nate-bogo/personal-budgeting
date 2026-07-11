// Pure functions — no I/O, no DB access.

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

function diffDays(a, b) {
  const parse = s => { const [y,m,d] = s.split('-').map(Number); return Date.UTC(y, m-1, d); };
  return Math.round((parse(b) - parse(a)) / 86400000);
}

function detectRecurring(transactions) {
  const eligible = transactions.filter(
    t => !t.isTransfer && !t.isCreditCardPayment && !t.isPending
  );

  const byMerchant = {};
  for (const t of eligible) {
    const key = t.normalizedMerchant || t.merchant || 'UNKNOWN';
    if (!byMerchant[key]) byMerchant[key] = [];
    byMerchant[key].push(t);
  }

  const recurring = [];

  for (const [merchant, txns] of Object.entries(byMerchant)) {
    if (txns.length < 2) continue;

    const sorted = [...txns].sort((a, b) => a.postedDate.localeCompare(b.postedDate));

    // Collapse same-merchant transactions within 7 days of each other into one.
    // Handles cases like a utility switching account numbers mid-year, which produces
    // two charges in the same month and destroys the interval average.
    const deduped = [];
    for (const t of sorted) {
      const prev = deduped[deduped.length - 1];
      if (prev && diffDays(prev.postedDate, t.postedDate) <= 7) {
        if (Math.abs(t.amountCents) > Math.abs(prev.amountCents)) deduped[deduped.length - 1] = t;
      } else {
        deduped.push(t);
      }
    }
    if (deduped.length < 2) continue;

    const intervals = [];
    for (let i = 1; i < deduped.length; i++) {
      intervals.push(diffDays(deduped[i-1].postedDate, deduped[i].postedDate));
    }

    const avgInterval = intervals.reduce((s, n) => s + n, 0) / intervals.length;

    let frequency;
    if      (avgInterval >= 6  && avgInterval <= 8)  { frequency = 'weekly'; }
    else if (avgInterval >= 12 && avgInterval <= 16) { frequency = 'biweekly'; }
    else if (avgInterval >= 25 && avgInterval <= 37) { frequency = 'monthly'; }
    else continue;

    const amounts  = deduped.map(t => t.amountCents);
    const avgAmt   = amounts.reduce((s, a) => s + a, 0) / amounts.length;
    if (avgAmt === 0) continue;

    const recent     = amounts.slice(-3);
    const rollingAvg = Math.round(recent.reduce((s, a) => s + a, 0) / recent.length);

    const maxVariance = amounts.length > 1
      ? Math.max(...amounts.map(a => Math.abs(a - avgAmt) / Math.abs(avgAmt)))
      : 0;
    const amountType = maxVariance <= 0.20 ? 'fixed' : maxVariance <= 0.60 ? 'variable' : 'seasonal';

    const lastDate     = deduped[deduped.length - 1].postedDate;
    const intervalDays = Math.round(avgInterval);

    recurring.push({
      merchant,
      categoryId:     sorted[sorted.length - 1].categoryId ?? null,
      amountCents:    rollingAvg,
      avgAmountCents: Math.round(avgAmt),
      minAmountCents: Math.min(...amounts),
      maxAmountCents: Math.max(...amounts),
      amountType,
      frequency,
      intervalDays,
      nextDate:    addDays(lastDate, intervalDays),
      lastDate,
      confidence:  deduped.length >= 3 ? 'high' : 'medium',
      occurrences: deduped.length,
    });
  }

  return recurring;
}

function projectPaychecks(config, todayStr, horizonDays) {
  const { anchorDate, amountCents, periodDays } = config;
  const endDate  = addDays(todayStr, horizonDays);
  const paychecks = [];

  let date = anchorDate;
  while (date <= todayStr) date = addDays(date, periodDays);

  while (date <= endDate) {
    paychecks.push({ date, amountCents, type: 'income', merchant: 'PAYCHECK' });
    date = addDays(date, periodDays);
  }

  return paychecks;
}

// Use when official pay dates are available (e.g. from the NYC OPA schedule).
function projectPaychecksByDates(officialDates, amountCents, todayStr, horizonDays) {
  const endDate = addDays(todayStr, horizonDays);
  return officialDates
    .filter(d => d > todayStr && d <= endDate)
    .map(d => ({ date: d, amountCents, type: 'income', merchant: 'PAYCHECK' }));
}

function normalizeName(s) {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
}

function buildTimeline(recurringExpenses, projectedPaychecks, obligations, todayStr, horizonDays) {
  const endDate = addDays(todayStr, horizonDays);
  const events  = {};

  function push(date, event) {
    if (date > todayStr && date <= endDate) {
      if (!events[date]) events[date] = [];
      events[date].push(event);
    }
  }

  // Obligations take precedence — suppress auto-detected recurring for any merchant
  // that the user has explicitly added as an obligation.
  const obligationMerchants = new Set((obligations ?? []).map(ob => normalizeName(ob.name)));

  for (const p of projectedPaychecks) {
    push(p.date, { type: 'income', merchant: p.merchant, amountCents: p.amountCents, source: 'paycheck' });
  }

  for (const item of recurringExpenses) {
    if (obligationMerchants.has(normalizeName(item.merchant))) continue;
    let date = item.nextDate;
    while (date <= todayStr) date = addDays(date, item.intervalDays);
    while (date <= endDate) {
      push(date, { type: 'expense', merchant: item.merchant, amountCents: item.amountCents, source: 'recurring', categoryId: item.categoryId, frequency: item.frequency });
      date = addDays(date, item.intervalDays);
    }
  }

  for (const ob of (obligations ?? [])) {
    const amt = ob.typicalCents ? -ob.typicalCents : 0;
    push(ob.date, { type: 'obligation', merchant: ob.name, amountCents: amt, source: 'obligation', obligationId: ob.id });
  }

  return Object.entries(events)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, evts]) => ({
      date,
      events: evts,
      netCents: evts.reduce((s, e) => s + e.amountCents, 0),
    }));
}

function computeDiscretionary(projectedPaychecks, recurringExpenses, horizonDays) {
  const months = horizonDays / 30.44;
  const totalIncome  = projectedPaychecks.reduce((s, p) => s + p.amountCents, 0);
  const totalExpense = recurringExpenses.reduce((s, e) => s + e.amountCents, 0);

  const monthlyIncomeCents     = Math.round(totalIncome  / months);
  const monthlyCommittedCents  = Math.round(totalExpense / months);

  return {
    monthlyIncomeCents,
    monthlyCommittedCents,
    monthlyDiscretionaryCents: monthlyIncomeCents + monthlyCommittedCents,
  };
}

function findCrunchWindows(timeline, startingBalanceCents, bufferCents) {
  let balance = startingBalanceCents;
  const windows = [];
  let current   = null;

  for (const day of timeline) {
    balance += day.netCents;
    if (balance < bufferCents) {
      if (!current) {
        current = { startDate: day.date, lowestBalanceCents: balance };
      } else if (balance < current.lowestBalanceCents) {
        current.lowestBalanceCents = balance;
      }
    } else if (current) {
      windows.push({ ...current, endDate: day.date, shortfallCents: bufferCents - current.lowestBalanceCents });
      current = null;
    }
  }

  if (current) {
    windows.push({ ...current, endDate: null, shortfallCents: bufferCents - current.lowestBalanceCents });
  }

  return windows;
}

// Cumulative balance for every day in the timeline (not just crunch windows) — powers the chart.
function buildBalanceCurve(timeline, startingBalanceCents) {
  let balance = startingBalanceCents;
  return timeline.map(day => {
    balance += day.netCents;
    return { date: day.date, balanceCents: balance };
  });
}

// Best/worst-case timelines swap each recurring item's amount for its historical min/max,
// so the balance band shows how much the projection could plausibly move. Fixed items still
// carry real (if narrow) min/max from detectRecurring, so this applies uniformly. Obligations
// and paychecks have no variance data and are held at their expected amount in both cases.
function toCaseVariant(recurringExpenses, which) {
  return recurringExpenses.map(item => {
    const amt = which === 'worst' ? item.minAmountCents : item.maxAmountCents;
    return { ...item, amountCents: amt ?? item.amountCents };
  });
}

function buildBalanceRange({ recurringExpenses, projectedPaychecks, obligations, todayDate, horizonDays, currentBalanceCents }) {
  const worstTimeline = buildTimeline(toCaseVariant(recurringExpenses, 'worst'), projectedPaychecks, obligations, todayDate, horizonDays);
  const bestTimeline  = buildTimeline(toCaseVariant(recurringExpenses, 'best'),  projectedPaychecks, obligations, todayDate, horizonDays);
  return {
    worst: buildBalanceCurve(worstTimeline, currentBalanceCents),
    best:  buildBalanceCurve(bestTimeline,  currentBalanceCents),
  };
}

export function buildForecast({
  transactions,
  paycheckConfig,
  officialPayDates,    // optional: array of YYYY-MM-DD strings from the NYC OPA schedule
  obligations,
  currentBalanceCents,
  horizonDays = 90,
  bufferCents = 100000,
  todayDate,
}) {
  const allRecurring    = detectRecurring(transactions ?? []);
  const recurringExpenses = allRecurring.filter(r => r.amountCents < 0);

  const amountCents = paycheckConfig?.amountCents ?? 0;
  const projectedPaychecks = (officialPayDates && officialPayDates.length > 0)
    ? projectPaychecksByDates(officialPayDates, amountCents, todayDate, horizonDays)
    : projectPaychecks(paycheckConfig, todayDate, horizonDays);

  const timeline = buildTimeline(recurringExpenses, projectedPaychecks, obligations ?? [], todayDate, horizonDays);

  const discretionary = computeDiscretionary(projectedPaychecks, recurringExpenses, horizonDays);

  const crunchWindows = findCrunchWindows(timeline, currentBalanceCents, bufferCents);

  const balanceCurve = buildBalanceCurve(timeline, currentBalanceCents);
  const balanceRange = buildBalanceRange({
    recurringExpenses, projectedPaychecks, obligations: obligations ?? [], todayDate, horizonDays, currentBalanceCents,
  });

  // Windows that only appear once variable/seasonal costs land at their historical high —
  // not a guarantee, but worth a heads-up beyond the expected-case crunchWindows above.
  const worstTimeline = buildTimeline(toCaseVariant(recurringExpenses, 'worst'), projectedPaychecks, obligations ?? [], todayDate, horizonDays);
  const expectedCrunchDates = new Set(crunchWindows.map(w => w.startDate));
  const possibleCrunchWindows = findCrunchWindows(worstTimeline, currentBalanceCents, bufferCents)
    .filter(w => !expectedCrunchDates.has(w.startDate));

  return {
    todayDate,
    horizonDays,
    recurringItems:   allRecurring,
    recurringExpenses,
    balanceCurve,
    balanceRange,
    possibleCrunchWindows,
    projectedPaychecks,
    timeline,
    discretionary,
    crunchWindows,
  };
}
