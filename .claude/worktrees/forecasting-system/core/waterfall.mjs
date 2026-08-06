// Pure functions — no I/O, no DB access.

function alloc(item, maxCents, remaining) {
  const amount  = Math.max(0, Math.min(remaining, maxCents));
  const current = item.currentCents  ?? 0;
  const target  = item.targetCents   ?? null;

  let etaMonths = null;
  if (target !== null) {
    if (current >= target) {
      etaMonths = 0;
    } else if (amount > 0) {
      etaMonths = Math.ceil((target - current) / amount);
    }
  }

  return {
    id:             item.id,
    name:           item.name,
    type:           item.type ?? 'debt',
    targetCents:    target,
    currentCents:   current,
    allocatedCents: amount,
    etaMonths,
    aprBasisPoints: item.aprBasisPoints ?? null,
  };
}

export function runWaterfall({ goals, debts, discretionaryCents, aprThresholdBasisPoints = 600 }) {
  const bufferGoals    = (goals ?? []).filter(g => g.type === 'buffer'    && g.status === 'active').sort((a,b) => a.priority - b.priority);
  const emergencyGoals = (goals ?? []).filter(g => g.type === 'emergency' && g.status === 'active').sort((a,b) => a.priority - b.priority);
  const highAprDebts   = (debts ?? []).filter(d => d.aprBasisPoints > aprThresholdBasisPoints);
  const sinkingGoals   = (goals ?? []).filter(g => ['sinking','retirement'].includes(g.type) && g.status === 'active').sort((a,b) => a.priority - b.priority);

  let remaining    = discretionaryCents;
  const allocations = [];

  function level(item, maxCents) {
    const result = alloc(item, maxCents, remaining);
    allocations.push(result);
    remaining -= result.allocatedCents;
  }

  for (const g of bufferGoals) {
    const needed = g.targetCents !== null ? Math.max(0, g.targetCents - (g.currentCents ?? 0)) : 0;
    level(g, needed);
  }

  for (const g of emergencyGoals) {
    const needed = g.targetCents !== null ? Math.max(0, g.targetCents - (g.currentCents ?? 0)) : (g.monthlyTargetCents ?? 0);
    level(g, needed);
  }

  for (const d of highAprDebts) {
    level({ ...d, type: 'debt', currentCents: 0, targetCents: d.balanceCents }, d.balanceCents);
  }

  for (const g of sinkingGoals) {
    const unfunded = g.targetCents !== null ? Math.max(0, g.targetCents - (g.currentCents ?? 0)) : remaining;
    const cap = g.monthlyTargetCents !== null && g.monthlyTargetCents !== undefined
      ? Math.min(g.monthlyTargetCents, unfunded)
      : unfunded;
    level(g, cap);
  }

  return { allocations, remainingCents: remaining, discretionaryCents };
}

// Divert newMonthlyTargetCents to goalId, show how that shifts ETAs upstream.
export function whatIf({ goals, debts, discretionaryCents, aprThresholdBasisPoints, goalId, newMonthlyTargetCents }) {
  const locked = Math.min(newMonthlyTargetCents, Math.max(0, discretionaryCents));
  const targetGoal = (goals ?? []).find(g => g.id === goalId);

  const reducedDisc = discretionaryCents - locked;
  const otherGoals  = (goals ?? []).filter(g => g.id !== goalId);

  const waterfall = runWaterfall({ goals: otherGoals, debts, discretionaryCents: reducedDisc, aprThresholdBasisPoints });

  const current = targetGoal?.currentCents ?? 0;
  const target  = targetGoal?.targetCents  ?? null;
  const eta     = (target !== null && locked > 0 && current < target)
    ? Math.ceil((target - current) / locked)
    : (target !== null && current >= target ? 0 : null);

  const lockedAlloc = {
    id:             goalId,
    name:           targetGoal?.name ?? 'Unknown',
    type:           targetGoal?.type ?? 'sinking',
    targetCents:    target,
    currentCents:   current,
    allocatedCents: locked,
    etaMonths:      eta,
    aprBasisPoints: null,
  };

  return {
    allocations:       [...waterfall.allocations, lockedAlloc],
    remainingCents:    waterfall.remainingCents,
    discretionaryCents,
    lockedAmount:      locked,
  };
}
