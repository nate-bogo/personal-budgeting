import { Router } from 'express';
import { formatDollars } from '../../core/money.mjs';
import { getPlanningState } from '../services/planning.mjs';

const router = Router();

router.get('/snapshot', (req, res) => {
  const state = getPlanningState();
  const { safeToSpend, waterfall, goals, dataFreshness } = state;

  // Headline is the period figure — "spend this much before payday" is the actionable number
  // for a phone glance. When period isn't available, the reason matters: a missing pay date is
  // a settings gap, but an unknown liquid balance means "we can't compute this at all yet" —
  // silently falling back to the monthly figure there would look like an answer when it isn't one.
  let headlineCents = safeToSpend.period?.safeToSpendNowCents ?? null;
  let headlineLabel;
  if (safeToSpend.period) {
    headlineLabel = `Safe to spend through ${safeToSpend.period.periodEnd}`;
  } else if (safeToSpend.periodUnavailableReason === 'liquid-balance-unknown') {
    headlineLabel = 'Unknown — account type data missing. Run a bank sync to see this figure.';
  } else {
    headlineCents = safeToSpend.monthly.safeToSpendMonthlyCents;
    headlineLabel = 'Monthly safe to spend — after committed recurring expenses and goal contributions';
  }

  const activeGoals = (goals ?? []).filter(g => g.status === 'active');
  const topUnfunded = activeGoals.find(g => g.targetCents !== null && (g.currentCents ?? 0) < g.targetCents);
  let topGoal = null;
  if (topUnfunded) {
    // Read the goal's own allocation and ETA straight from the waterfall rather than
    // re-deriving it here, so this can never drift from what the Goals tab shows.
    const alloc = waterfall.allocations.find(a => a.id === topUnfunded.id);
    if (alloc && alloc.etaMonths !== null) {
      topGoal = { name: topUnfunded.name, etaMonths: alloc.etaMonths };
    }
  }

  res.json({
    asOf: state.today,
    headline: headlineCents !== null ? formatDollars(headlineCents) : null,
    headlineLabel,
    safeToSpendCents: headlineCents,
    monthlyDiscretionary: formatDollars(safeToSpend.monthly.safeToSpendMonthlyCents) + '/mo',
    discretionaryCents: safeToSpend.monthly.safeToSpendMonthlyCents,
    nextPaycheck: safeToSpend.period?.periodEnd ?? null,
    topGoal,
    crunchWindows: state.forecast.crunchWindows,
    dataFreshness,
    safeToSpend,
  });
});

export default router;
