import { Router } from 'express';
import db from '../db.mjs';

const router = Router();

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function fmtDollars(cents) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const d   = Math.floor(abs / 100);
  const c   = String(abs % 100).padStart(2, '0');
  return (neg ? '-$' : '$') + d.toLocaleString('en-US') + '.' + c;
}

router.get('/snapshot', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);

  const snap = db.prepare(
    'SELECT discretionaryMonthlyCents, payloadJSON FROM forecast_snapshots ORDER BY id DESC LIMIT 1'
  ).get();

  const settings = db.prepare('SELECT key, value FROM settings').all();
  const S = Object.fromEntries(settings.map(r => [r.key, r.value]));

  let nextPaycheck = null;
  if (S['paycheck.anchorDate'] && S['paycheck.periodDays']) {
    const period = parseInt(S['paycheck.periodDays'], 10);
    let d = S['paycheck.anchorDate'];
    while (d <= today) d = addDays(d, period);
    nextPaycheck = d;
  }

  const goals = db.prepare("SELECT * FROM goals WHERE status='active' ORDER BY priority, id").all();
  const disc  = snap?.discretionaryMonthlyCents ?? 0;

  const topUnfunded = goals.find(g => g.targetCents !== null && (g.currentCents ?? 0) < g.targetCents);
  let topGoal = null;
  if (topUnfunded && disc > 0) {
    const eta = Math.ceil((topUnfunded.targetCents - (topUnfunded.currentCents ?? 0)) / disc);
    topGoal = { name: topUnfunded.name, etaMonths: eta };
  }

  let crunchWindows = [];
  if (snap?.payloadJSON) {
    try { crunchWindows = JSON.parse(snap.payloadJSON).crunchWindows ?? []; } catch (_) {}
  }

  res.json({
    asOf:                today,
    monthlyDiscretionary: fmtDollars(disc) + '/mo',
    discretionaryCents:  disc,
    nextPaycheck,
    topGoal,
    crunchWindows,
    snapshotAge: snap ? 'available' : 'none — run forecast first',
  });
});

export default router;
