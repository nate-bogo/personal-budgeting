import { Router } from 'express';
import db from '../db.mjs';
import { matchObligations } from '../../core/reconcile.mjs';
import { buildPatch } from '../lib/patch.mjs';
import { invalidatePlanningCache } from '../services/planning.mjs';

const router = Router();

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// GET /api/obligations?grouped=1  — one row per distinct name (next due + count)
// GET /api/obligations?withinDays=N — all occurrences within N days (default 90)
router.get('/obligations', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);

  if (req.query.grouped === '1') {
    const rows = db.prepare(`
      SELECT o.name, MIN(o.date) AS nextDate, o.typicalCents, COUNT(*) AS scheduledCount,
        MAX(o.date) AS lastScheduledDate,
        o.categoryId, c.name AS categoryName
      FROM obligations o
      LEFT JOIN categories c ON c.id = o.categoryId
      WHERE o.date >= ?
      GROUP BY o.name
      ORDER BY MIN(o.date) ASC
    `).all(today);
    return res.json(rows);
  }

  const withinDays = parseInt(req.query.withinDays ?? '90', 10);
  const endDate    = addDays(today, withinDays);
  const rows = db.prepare(
    'SELECT * FROM obligations WHERE date >= ? AND date <= ? ORDER BY date ASC'
  ).all(today, endDate);
  res.json(rows);
});

// PUT /api/obligations/by-name?name=Rent — updates name/amount/category for all future occurrences
// Body: { name?, typicalCents?, categoryId? } — OR — { name?, splitBy: N } to divide each row's amount by N
router.put('/obligations/by-name', (req, res) => {
  const { name } = req.query;
  const { name: newName, typicalCents, splitBy, categoryId } = req.body;
  if (!name) return res.status(400).json({ error: 'name query param required' });
  const today = new Date().toISOString().slice(0, 10);
  let result;
  if (splitBy && splitBy > 1) {
    result = db.prepare(`
      UPDATE obligations SET
        name         = COALESCE(?, name),
        typicalCents = ROUND(CAST(typicalCents AS REAL) / ?),
        categoryId   = COALESCE(?, categoryId)
      WHERE name = ? AND date >= ?
    `).run(newName ?? null, splitBy, categoryId ?? null, name, today);
  } else {
    result = db.prepare(`
      UPDATE obligations SET
        name         = COALESCE(?, name),
        typicalCents = COALESCE(?, typicalCents),
        categoryId   = COALESCE(?, categoryId)
      WHERE name = ? AND date >= ?
    `).run(newName ?? null, typicalCents ?? null, categoryId ?? null, name, today);
  }
  if (result.changes > 0) invalidatePlanningCache();
  res.json({ ok: true, updated: result.changes });
});

// DELETE /api/obligations/by-name?name=Rent — removes all future occurrences for a given name
// Must be registered BEFORE /:id to avoid Express matching 'by-name' as an id param.
router.delete('/obligations/by-name', (req, res) => {
  const { name } = req.query;
  if (!name) return res.status(400).json({ error: 'name query param required' });
  const today = new Date().toISOString().slice(0, 10);
  const result = db.prepare(`DELETE FROM obligations WHERE name=? AND date >= ?`).run(name, today);
  if (result.changes > 0) invalidatePlanningCache();
  res.json({ ok: true, deleted: result.changes });
});

// POST /api/reconcile — auto-match obligations to transactions by merchant name + month.
// Safe to re-run: only fills NULL obligationId slots, never overwrites manual links.
router.post('/reconcile', (req, res) => {
  const obligations = db.prepare(
    'SELECT id, name, date, categoryId FROM obligations ORDER BY date ASC'
  ).all();

  if (obligations.length === 0) {
    return res.json({ ok: true, matched: 0, applied: 0 });
  }

  // matchObligations (core/reconcile.mjs) only ever matches within the same calendar month as
  // the obligation, so the transaction scan only needs to cover the months obligations actually
  // fall in — previously this loaded every transaction ever imported. obligations is already
  // sorted by date ASC, so the first/last rows give the range without a separate MIN/MAX query.
  const minMonth = obligations[0].date.slice(0, 7);
  const maxMonth = obligations[obligations.length - 1].date.slice(0, 7);

  const transactions = db.prepare(`
    SELECT id, postedDate, amountCents, merchant, rawDescription,
           isTransfer, isCreditCardPayment, obligationId, categoryId
    FROM transactions
    WHERE substr(postedDate,1,7) BETWEEN ? AND ?
  `).all(minMonth, maxMonth);

  const matches = matchObligations(obligations, transactions);

  const updateTxn = db.prepare(`
    UPDATE transactions
    SET obligationId = ?,
        categoryId   = COALESCE(categoryId, ?),
        reviewStatus = CASE WHEN categoryId IS NULL AND ? IS NOT NULL THEN 'approved' ELSE reviewStatus END,
        updatedAt    = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id = ? AND obligationId IS NULL
  `);

  let applied = 0;
  const applyAll = db.transaction(() => {
    for (const m of matches) {
      const r = updateTxn.run(m.obligationId, m.categoryId, m.categoryId, m.transactionId);
      if (r.changes > 0) applied++;
    }
  });
  applyAll();

  res.json({ ok: true, matched: matches.length, applied });
});

router.post('/obligations', (req, res) => {
  const { name, date, typicalCents, linkedGoalId, source, categoryId } = req.body;
  if (!name || !date) return res.status(400).json({ error: 'name and date required' });
  const r = db.prepare(`
    INSERT INTO obligations (name, date, typicalCents, linkedGoalId, source, confirmed, categoryId)
    VALUES (?, ?, ?, ?, ?, 1, ?)
  `).run(name, date, typicalCents ?? null, linkedGoalId ?? null, source ?? 'manual', categoryId ?? null);
  invalidatePlanningCache();
  res.status(201).json(db.prepare('SELECT * FROM obligations WHERE id=?').get(r.lastInsertRowid));
});

// Only columns present in req.body are touched (see api/lib/patch.mjs) — typicalCents,
// linkedGoalId, and categoryId used to bind bare, silently wiping them on any partial edit.
router.put('/obligations/:id', (req, res) => {
  const { id } = req.params;
  const { sets, params } = buildPatch(req.body, [
    'name', 'date', 'typicalCents', 'linkedGoalId', 'confirmed', 'categoryId',
  ]);
  if (sets.length) {
    db.prepare(`UPDATE obligations SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
    invalidatePlanningCache();
  }
  const ob = db.prepare('SELECT * FROM obligations WHERE id=?').get(id);
  if (!ob) return res.status(404).json({ error: 'not found' });
  res.json(ob);
});

router.delete('/obligations/:id', (req, res) => {
  const result = db.prepare('DELETE FROM obligations WHERE id=?').run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'not found' });
  invalidatePlanningCache();
  res.json({ deleted: true });
});

export default router;
