import { Router } from 'express';
import db from '../db.mjs';
import { runWaterfall, whatIf } from '../../core/waterfall.mjs';

const router = Router();

function latestDiscretionary() {
  const snap = db.prepare(
    'SELECT discretionaryMonthlyCents FROM forecast_snapshots ORDER BY id DESC LIMIT 1'
  ).get();
  return snap?.discretionaryMonthlyCents ?? 0;
}

router.get('/goals', (req, res) => {
  const goals = db.prepare('SELECT * FROM goals ORDER BY priority, id').all();
  const debts = db.prepare('SELECT * FROM debts ORDER BY aprBasisPoints DESC, id').all();
  const discretionaryCents = latestDiscretionary();
  const waterfall = runWaterfall({ goals, debts, discretionaryCents, aprThresholdBasisPoints: 600 });
  res.json({ goals, debts, waterfall, discretionaryCents });
});

router.post('/goals', (req, res) => {
  const { name, type, priority, targetCents, currentCents, monthlyTargetCents, horizon, notes } = req.body;
  if (!name || !type) return res.status(400).json({ error: 'name and type required' });
  const r = db.prepare(`
    INSERT INTO goals (name, type, priority, targetCents, currentCents, monthlyTargetCents, horizon, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(name, type, priority ?? 100, targetCents ?? null, currentCents ?? 0,
         monthlyTargetCents ?? null, horizon ?? null, notes ?? null);
  res.json(db.prepare('SELECT * FROM goals WHERE id=?').get(r.lastInsertRowid));
});

router.put('/goals/:id', (req, res) => {
  const { name, priority, targetCents, currentCents, monthlyTargetCents, horizon, status, notes } = req.body;
  const { id } = req.params;
  db.prepare(`
    UPDATE goals SET
      name               = COALESCE(?, name),
      priority           = COALESCE(?, priority),
      targetCents        = ?,
      currentCents       = COALESCE(?, currentCents),
      monthlyTargetCents = ?,
      horizon            = ?,
      status             = COALESCE(?, status),
      notes              = ?
    WHERE id = ?
  `).run(name, priority, targetCents, currentCents, monthlyTargetCents, horizon, status, notes, id);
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
  const debt = db.prepare('SELECT * FROM debts WHERE id=?').get(id);
  if (!debt) return res.status(404).json({ error: 'not found' });
  res.json(debt);
});

router.delete('/goals/:id', (req, res) => {
  const { id } = req.params;
  const info = db.prepare('DELETE FROM goals WHERE id=?').run(id);
  if (info.changes === 0) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true });
});

router.delete('/debts/:id', (req, res) => {
  const { id } = req.params;
  const info = db.prepare('DELETE FROM debts WHERE id=?').run(id);
  if (info.changes === 0) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true });
});

router.post('/goals/whatif', (req, res) => {
  const { goalId, newMonthlyTargetCents } = req.body;
  if (goalId === undefined || newMonthlyTargetCents === undefined) {
    return res.status(400).json({ error: 'goalId and newMonthlyTargetCents required' });
  }
  const goals = db.prepare('SELECT * FROM goals ORDER BY priority, id').all();
  const debts = db.prepare('SELECT * FROM debts ORDER BY aprBasisPoints DESC').all();
  const discretionaryCents = latestDiscretionary();
  const result = whatIf({ goals, debts, discretionaryCents, aprThresholdBasisPoints: 600, goalId, newMonthlyTargetCents });
  res.json(result);
});

export default router;
