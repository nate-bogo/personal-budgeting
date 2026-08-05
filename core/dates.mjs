// Pure date helpers — no I/O, no DB access. Dates are always YYYY-MM-DD strings (see CLAUDE.md
// invariants); parsed via Date.UTC so day arithmetic never shifts across a local timezone's DST
// boundary. Previously duplicated: addDays in core/forecast.mjs, api/routes/dashboard.mjs,
// api/routes/obligations.mjs, and schema/seed-pay-dates.mjs; diffDays in core/forecast.mjs and
// core/safe-to-spend.mjs.

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// Signed: positive when b is after a.
export function diffDays(a, b) {
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((parse(b) - parse(a)) / 86400000);
}

// Absolute distance in days — a distinct export, not a wrapper flag, because core/reconcile.mjs's
// obligation-matching sort needs "how close" regardless of direction, and silently swapping a
// signed diffDays in for this would flip which candidate sorts first for dates before the
// obligation vs. after it.
export function absDiffDays(a, b) {
  return Math.abs(diffDays(a, b));
}
