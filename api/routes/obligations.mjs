import { Router } from 'express';
import db from '../db.mjs';

const router = Router();

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

router.get('/obligations', (req, res) => {
  const today      = new Date().toISOString().slice(0, 10);
  const withinDays = parseInt(req.query.withinDays ?? '90', 10);
  const endDate    = addDays(today, withinDays);
  const rows = db.prepare(
    'SELECT * FROM obligations WHERE date >= ? AND date <= ? ORDER BY date ASC'
  ).all(today, endDate);
  res.json(rows);
});

router.post('/obligations', (req, res) => {
  const { name, date, typicalCents, linkedGoalId, source } = req.body;
  if (!name || !date) return res.status(400).json({ error: 'name and date required' });
  const r = db.prepare(`
    INSERT INTO obligations (name, date, typicalCents, linkedGoalId, source, confirmed)
    VALUES (?, ?, ?, ?, ?, 1)
  `).run(name, date, typicalCents ?? null, linkedGoalId ?? null, source ?? 'manual');
  res.status(201).json(db.prepare('SELECT * FROM obligations WHERE id=?').get(r.lastInsertRowid));
});

router.put('/obligations/:id', (req, res) => {
  const { name, date, typicalCents, linkedGoalId, confirmed } = req.body;
  const { id } = req.params;
  db.prepare(`
    UPDATE obligations SET
      name         = COALESCE(?, name),
      date         = COALESCE(?, date),
      typicalCents = ?,
      linkedGoalId = ?,
      confirmed    = COALESCE(?, confirmed)
    WHERE id = ?
  `).run(name, date, typicalCents, linkedGoalId, confirmed, id);
  const ob = db.prepare('SELECT * FROM obligations WHERE id=?').get(id);
  if (!ob) return res.status(404).json({ error: 'not found' });
  res.json(ob);
});

router.delete('/obligations/:id', (req, res) => {
  const result = db.prepare('DELETE FROM obligations WHERE id=?').run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'not found' });
  res.json({ deleted: true });
});

export default router;
