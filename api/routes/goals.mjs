import { Router } from 'express';
import db from '../db.mjs';
import { whatIf } from '../../core/waterfall.mjs';
import { getPlanningState, invalidatePlanningCache } from '../services/planning.mjs';
import { buildPatch } from '../lib/patch.mjs';

const router = Router();

router.get('/goals', (req, res) => {
  const state = getPlanningState();
  res.json({
    goals: state.goals,
    debts: state.debts,
    waterfall: state.waterfall,
    discretionaryCents: state.forecast.discretionary.monthlyDiscretionaryCents,
    safeToSpend: state.safeToSpend,
  });
});

router.post('/goals', (req, res) => {
  const { name, type, priority, targetCents, currentCents, monthlyTargetCents, horizon, notes } = req.body;
  if (!name || !type) return res.status(400).json({ error: 'name and type required' });
  const r = db.prepare(`
    INSERT INTO goals (name, type, priority, targetCents, currentCents, monthlyTargetCents, horizon, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(name, type, priority ?? 100, targetCents ?? null, currentCents ?? 0,
         monthlyTargetCents ?? null, horizon ?? null, notes ?? null);
  invalidatePlanningCache();
  res.json(db.prepare('SELECT * FROM goals WHERE id=?').get(r.lastInsertRowid));
});

// Only columns present in req.body are touched (see api/lib/patch.mjs) — the shipped goal-edit
// UI (web/index.html) sends just name/targetCents/currentCents/monthlyTargetCents, and this used
// to bind `horizon`/`notes` bare, silently wiping both to NULL on every edit.
router.put('/goals/:id', (req, res) => {
  const { id } = req.params;
  const { sets, params } = buildPatch(req.body, [
    'name', 'priority', 'targetCents', 'currentCents', 'monthlyTargetCents', 'horizon', 'status', 'notes',
  ]);
  if (sets.length) {
    db.prepare(`UPDATE goals SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
    invalidatePlanningCache();
  }
  const goal = db.prepare('SELECT * FROM goals WHERE id=?').get(id);
  if (!goal) return res.status(404).json({ error: 'not found' });
  res.json(goal);
});

router.get('/debts', (req, res) => {
  res.json(db.prepare('SELECT * FROM debts ORDER BY aprBasisPoints DESC, id').all());
});

router.post('/debts', (req, res) => {
  const { name, balanceCents, aprBasisPoints, minPaymentCents } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  const r = db.prepare(`
    INSERT INTO debts (name, balanceCents, aprBasisPoints, minPaymentCents) VALUES (?, ?, ?, ?)
  `).run(name, balanceCents ?? 0, aprBasisPoints ?? 0, minPaymentCents ?? 0);
  invalidatePlanningCache();
  res.json(db.prepare('SELECT * FROM debts WHERE id=?').get(r.lastInsertRowid));
});

router.put('/debts/:id', (req, res) => {
  const { name, balanceCents, aprBasisPoints, minPaymentCents } = req.body;
  const { id } = req.params;
  db.prepare(`
    UPDATE debts SET
      name            = COALESCE(?, name),
      balanceCents    = COALESCE(?, balanceCents),
      aprBasisPoints  = COALESCE(?, aprBasisPoints),
      minPaymentCents = COALESCE(?, minPaymentCents)
    WHERE id = ?
  `).run(name, balanceCents, aprBasisPoints, minPaymentCents, id);
  invalidatePlanningCache();
  const debt = db.prepare('SELECT * FROM debts WHERE id=?').get(id);
  if (!debt) return res.status(404).json({ error: 'not found' });
  res.json(debt);
});

router.delete('/goals/:id', (req, res) => {
  const { id } = req.params;
  const info = db.prepare('DELETE FROM goals WHERE id=?').run(id);
  if (info.changes === 0) return res.status(404).json({ error: 'not found' });
  invalidatePlanningCache();
  res.json({ ok: true });
});

router.delete('/debts/:id', (req, res) => {
  const { id } = req.params;
  const info = db.prepare('DELETE FROM debts WHERE id=?').run(id);
  if (info.changes === 0) return res.status(404).json({ error: 'not found' });
  invalidatePlanningCache();
  res.json({ ok: true });
});

router.post('/goals/whatif', (req, res) => {
  const { goalId, newMonthlyTargetCents } = req.body;
  if (goalId === undefined || newMonthlyTargetCents === undefined) {
    return res.status(400).json({ error: 'goalId and newMonthlyTargetCents required' });
  }
  const state = getPlanningState();
  const discretionaryCents = state.forecast.discretionary.monthlyDiscretionaryCents;
  const result = whatIf({ goals: state.goals, debts: state.debts, discretionaryCents,
    aprThresholdBasisPoints: 600, goalId, newMonthlyTargetCents });
  res.json(result);
});

export default router;
