// Pure functions — no I/O, no DB access.
//
// Computes the "Safe to Spend" figure from the forecast + waterfall outputs. One engine
// backing two horizons, so they can never disagree with each other:
//   - `monthly` — the structural number the goal waterfall and goal ETAs run on.
//   - `period`  — "spend this much before your next paycheck lands," the actionable,
//     day-to-day number.
//
// Both figures deduct the full goal-waterfall allocation before reporting what's left.
// That is what makes the number *safe* rather than just "money currently in the account" —
// spending it will not quietly starve the emergency fund or a debt payoff.

function diffDays(a, b) {
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((parse(b) - parse(a)) / 86400000);
}

// Spreads a monthly figure across `days` using the same 30.44 days/month constant the
// forecast engine uses everywhere else, so a prorated slice and the monthly total it was
// sliced from are always consistent with one another.
function proratedCents(monthlyCents, days) {
  return Math.round(monthlyCents * days / 30.44);
}

export function computeSafeToSpend({
  timeline,              // from buildForecast(); used to sum committed outflows before next pay
  discretionary,         // from buildForecast(): { monthlyIncomeCents, monthlyCommittedCents, monthlyObligationsCents }
  liquidBalanceCents,    // checking + savings only — never brokerage/retirement, never card debt
  liquidBalanceKnown = true,       // false when no account has a recognized checking/savings
                                   // subtype yet (e.g. before a first bridge pull) — distinguishes
                                   // "genuinely $0" from "we don't know," see api/services/planning.mjs
  cardStatementBalanceCents = 0,   // unpaid statement balance, positive = owed
  cardStatementDueDate = null,     // YYYY-MM-DD, or null if no card / no statement on file
  goalAllocationsCents,            // sum of waterfall.allocations[].allocatedCents
  bufferCents,
  todayDate,
  nextPaycheckDate = null,         // next projected paycheck date, or null if none is known
}) {
  // --- Monthly: the structural number goals/ETAs run on ---
  //
  // Card statement balance is deliberately absent here: the purchases behind it already
  // reduced committedRecurringCents (or actual spend) when they were charged. Subtracting
  // the statement balance too would double-count the same money — the one invariant this
  // whole project is built around (see core/spend.mjs).
  const monthlyComponents = [
    { label: 'Income',              cents: discretionary.monthlyIncomeCents },
    { label: 'Committed recurring', cents: discretionary.monthlyCommittedCents },
    { label: 'Obligations',         cents: discretionary.monthlyObligationsCents },
    { label: 'Goal contributions',  cents: -goalAllocationsCents },
  ];
  const safeToSpendMonthlyCents = monthlyComponents.reduce((s, c) => s + c.cents, 0);

  const monthly = {
    incomeCents:             discretionary.monthlyIncomeCents,
    committedRecurringCents: discretionary.monthlyCommittedCents,
    obligationsMonthlyCents: discretionary.monthlyObligationsCents,
    goalContributionsCents:  -goalAllocationsCents,
    safeToSpendMonthlyCents,
    components: monthlyComponents,
  };

  // --- Period: what's actually spendable right now, before the next paycheck lands ---
  //
  // period stays null in two distinct situations, and callers need to tell them apart to show
  // an honest message instead of just a blank card:
  //   'no-pay-date'            — we don't know when the next paycheck lands
  //   'liquid-balance-unknown' — we know the pay date, but not the liquid balance to start from
  // A confidently-wrong number (liquid balance silently treated as $0) is worse than an
  // explicit "unknown" — the whole point of this figure is to be trustworthy.
  let period = null;
  let periodUnavailableReason = null;
  if (!nextPaycheckDate || nextPaycheckDate <= todayDate) {
    periodUnavailableReason = 'no-pay-date';
  } else if (!liquidBalanceKnown) {
    periodUnavailableReason = 'liquid-balance-unknown';
  } else {
    const periodDays = diffDays(todayDate, nextPaycheckDate);

    // Every timeline day strictly before nextPaycheckDate is outflow-only: it IS the next
    // paycheck, so by definition no income event lands before it. Reuses the timeline
    // buildForecast already produced instead of re-deriving committed costs a second way.
    const committedBeforeNextPayCents = (timeline ?? [])
      .filter(d => d.date < nextPaycheckDate)
      .reduce((s, d) => s + d.netCents, 0);

    // The purchases behind the statement already left committedBeforeNextPayCents alone —
    // they're not obligations or detected-recurring events, they're one-off card swipes the
    // timeline never modeled as outflow events. The statement balance is cash in checking
    // already spoken for. Only counts if due before the next paycheck arrives; a due date
    // past that is the next period's concern, not this one's.
    const cardStatementDueCents = (cardStatementDueDate && cardStatementDueDate <= nextPaycheckDate)
      ? -Math.abs(cardStatementBalanceCents)
      : 0;

    const goalProratedCents = -proratedCents(goalAllocationsCents, periodDays);

    const periodComponents = [
      { label: 'Liquid balance',       cents: liquidBalanceCents },
      { label: 'Starter buffer',       cents: -bufferCents },
      { label: 'Bills due before pay', cents: committedBeforeNextPayCents },
      { label: 'Card statement due',   cents: cardStatementDueCents },
      { label: 'Goals (prorated)',     cents: goalProratedCents },
    ];
    const safeToSpendNowCents = periodComponents.reduce((s, c) => s + c.cents, 0);

    period = {
      periodStart: todayDate,
      periodEnd:   nextPaycheckDate,
      periodDays,
      liquidBalanceCents,
      bufferCents,
      committedBeforeNextPayCents,
      cardStatementDueCents,
      goalProratedCents,
      safeToSpendNowCents,
      dailyRateCents: periodDays > 0 ? Math.round(safeToSpendNowCents / periodDays) : safeToSpendNowCents,
      components: periodComponents,
    };
  }

  return { monthly, period, periodUnavailableReason };
}
