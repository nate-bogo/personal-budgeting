// Pure functions — no I/O, no DB access.
import { isSpendEligible } from './spend.mjs';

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
  const eligible = transactions.filter(t => isSpendEligible(t) && !t.isPending);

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
    if      (avgInterval >= 6   && avgInterval <= 8)   { frequency = 'weekly'; }
    else if (avgInterval >= 12  && avgInterval <= 16)  { frequency = 'biweekly'; }
    else if (avgInterval >= 25  && avgInterval <= 37)  { frequency = 'monthly'; }
    else if (avgInterval >= 85  && avgInterval <= 100) { frequency = 'quarterly'; }
    else if (avgInterval >= 350 && avgInterval <= 380) { frequency = 'annual'; }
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

// Obligations take precedence over auto-detected recurring items for the same merchant —
// shared by the timeline (avoids a duplicate line item) and the discretionary total
// (avoids double-counting the same real-world cost twice).
function buildObligationMerchantSet(obligations) {
  return new Set((obligations ?? []).map(ob => normalizeName(ob.name)));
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

  const obligationMerchants = buildObligationMerchantSet(obligations);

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

function computeDiscretionary(paycheckConfig, recurringExpenses, obligations, todayStr, horizonDays) {
  const months  = horizonDays / 30.44;
  const endDate = addDays(todayStr, horizonDays);

  // Amortized directly from the paycheck's own interval (amount * 30.44 / periodDays), the same
  // way recurring expenses are below — NOT occurrence-counted from projectedPaychecks within the
  // horizon window. Occurrence-counting is horizon-dependent and lumpy: a biweekly paycheck is
  // 2.167 paychecks/month on average, but a 90-day window catches 6 or 7 depending on where the
  // anchor date happens to land relative to today, a ~±7% swing that propagated into
  // discretionary, the waterfall, and Safe to Spend for no economic reason. periodDays is the
  // same nominal cadence used to project paycheck dates for the timeline (via
  // officialPayDates/projectPaychecksByDates when available, which shift individual dates around
  // holidays but don't change the average interval), so amortizing against it here stays
  // accurate independent of horizon length.
  const periodDays = paycheckConfig?.periodDays > 0 ? paycheckConfig.periodDays : null;
  const monthlyIncomeCents = periodDays
    ? Math.round(((paycheckConfig.amountCents ?? 0) * 30.44) / periodDays)
    : 0;

  // Amortize each item to a monthly rate directly from its own interval (amount * 30.44 /
  // intervalDays), rather than counting occurrences that happen to fall inside the forecast
  // horizon. Occurrence-counting is horizon-dependent and lumpy for anything slower than the
  // horizon itself (a quarterly or annual bill can land 0 or 1 times in a 90-day window);
  // per-item amortization gives a stable monthly rate regardless of horizon length or where a
  // due date happens to fall. Items suppressed by a matching obligation are excluded here too,
  // the same as in the timeline, so a cost that's both auto-detected and manually tracked as an
  // obligation is never counted twice.
  const obligationMerchants = buildObligationMerchantSet(obligations);
  const monthlyCommittedCents = Math.round(
    recurringExpenses
      .filter(e => !obligationMerchants.has(normalizeName(e.merchant)))
      .reduce((s, e) => s + (e.amountCents * 30.44) / e.intervalDays, 0)
  );

  // Obligations are one-off dated entries (not periodic like recurring items), so they're
  // amortized the same way income is: sum what falls inside the horizon, divide by the number
  // of months the horizon spans.
  const totalObligationCents = (obligations ?? [])
    .filter(ob => ob.date > todayStr && ob.date <= endDate)
    .reduce((s, ob) => s + (ob.typicalCents ? -ob.typicalCents : 0), 0);
  const monthlyObligationsCents = Math.round(totalObligationCents / months);

  return {
    monthlyIncomeCents,
    monthlyCommittedCents,
    monthlyObligationsCents,
    monthlyDiscretionaryCents: monthlyIncomeCents + monthlyCommittedCents + monthlyObligationsCents,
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

  const discretionary = computeDiscretionary(paycheckConfig, recurringExpenses, obligations ?? [], todayDate, horizonDays);

  const crunchWindows = findCrunchWindows(timeline, currentBalanceCents, bufferCents);

  return {
    todayDate,
    horizonDays,
    recurringItems:   allRecurring,
    recurringExpenses,
    projectedPaychecks,
    timeline,
    discretionary,
    crunchWindows,
  };
}
