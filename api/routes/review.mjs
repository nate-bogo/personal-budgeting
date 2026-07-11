import { Router } from 'express';
import db from '../db.mjs';

const router = Router();

// Bulk must be registered before /:id so Express doesn't match 'bulk' as an id param.
router.post('/review/bulk', (req, res) => {
  const { ids, categoryId, makeRule = false, ruleScope = 'merchant' } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids array required' });
  }
  if (!Number.isInteger(categoryId)) {
    return res.status(400).json({ error: 'categoryId required' });
  }

  const cat = db.prepare('SELECT id FROM categories WHERE id=?').get(categoryId);
  if (!cat) return res.status(400).json({ error: 'Unknown categoryId' });

  const numericIds = [...new Set(ids.map(rawId => parseInt(rawId, 10)).filter(Number.isInteger))];

  const doBulk = db.transaction(() => {
    if (numericIds.length === 0) return { approved: [], ruleId: null };

    const placeholders = numericIds.map(() => '?').join(',');
    const txns = db.prepare(`SELECT * FROM transactions WHERE id IN (${placeholders})`).all(...numericIds);
    if (txns.length === 0) return { approved: [], ruleId: null };
    const txnById = new Map(txns.map(t => [t.id, t]));

    let ruleId = null;
    if (makeRule) {
      const first = numericIds.map(id => txnById.get(id)).find(Boolean);
      const method     = ruleScope === 'description' ? 'description' : 'merchant-exact';
      const matchValue = ruleScope === 'description'
        ? (first.rawDescription ?? first.normalizedMerchant)
        : first.normalizedMerchant;
      const ins = db.prepare(`
        INSERT INTO categorization_rules (priority, method, matchValue, targetCategoryId, source)
        VALUES (0, ?, ?, ?, 'user')
      `).run(method, matchValue, categoryId);
      ruleId = ins.lastInsertRowid;
    }

    db.prepare(`
      UPDATE transactions SET categoryId=?, reviewStatus='approved',
        updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id IN (${placeholders})
    `).run(categoryId, ...numericIds);

    const insertAudit = db.prepare(`
      INSERT INTO audit_log (entityType, entityId, action, beforeJSON, afterJSON)
      VALUES ('transaction', ?, 'review', ?, ?)
    `);
    const after = JSON.stringify({ categoryId, reviewStatus: 'approved', ruleId });
    const approved = [];
    for (const id of numericIds) {
      const txn = txnById.get(id);
      if (!txn) continue;
      insertAudit.run(id, JSON.stringify({ categoryId: txn.categoryId, reviewStatus: txn.reviewStatus }), after);
      approved.push(id);
    }

    return { approved, ruleId };
  });

  try {
    const result = doBulk();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(err.status ?? 500).json({ error: err.message });
  }
});

router.post('/review/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { categoryId, makeRule = false, ruleScope = 'merchant' } = req.body;

  if (!Number.isInteger(categoryId)) {
    return res.status(400).json({ error: 'categoryId required' });
  }

  const doReview = db.transaction(() => {
    const txn = db.prepare('SELECT * FROM transactions WHERE id=?').get(id);
    if (!txn) throw Object.assign(new Error('Not found'), { status: 404 });

    const cat = db.prepare('SELECT id FROM categories WHERE id=?').get(categoryId);
    if (!cat) throw Object.assign(new Error('Unknown categoryId'), { status: 400 });

    const before = { categoryId: txn.categoryId, reviewStatus: txn.reviewStatus };

    db.prepare(`
      UPDATE transactions SET categoryId=?, reviewStatus='approved',
        updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id=?
    `).run(categoryId, id);

    let ruleId = null;
    if (makeRule) {
      const method     = ruleScope === 'description' ? 'description' : 'merchant-exact';
      const matchValue = ruleScope === 'description'
        ? (txn.rawDescription ?? txn.normalizedMerchant)
        : txn.normalizedMerchant;

      const ins = db.prepare(`
        INSERT INTO categorization_rules (priority, method, matchValue, targetCategoryId, source)
        VALUES (0, ?, ?, ?, 'user')
      `).run(method, matchValue, categoryId);
      ruleId = ins.lastInsertRowid;
    }

    const after = { categoryId, reviewStatus: 'approved', ruleId };
    db.prepare(`
      INSERT INTO audit_log (entityType, entityId, action, beforeJSON, afterJSON)
      VALUES ('transaction', ?, 'review', ?, ?)
    `).run(id, JSON.stringify(before), JSON.stringify(after));

    return { ruleId };
  });

  try {
    const result = doReview();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(err.status ?? 500).json({ error: err.message });
  }
});


// Undo simply resets reviewStatus to needsReview — no audit log dependency.
router.post('/review/:id/undo', (req, res) => {
  const id = parseInt(req.params.id, 10);

  const txn = db.prepare('SELECT reviewStatus FROM transactions WHERE id=?').get(id);
  if (!txn) return res.status(404).json({ error: 'not found' });

  const before = { reviewStatus: txn.reviewStatus };

  db.prepare(`
    UPDATE transactions SET reviewStatus='needsReview',
      updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id=?
  `).run(id);

  db.prepare(`
    INSERT INTO audit_log (entityType, entityId, action, beforeJSON, afterJSON)
    VALUES ('transaction', ?, 'undo', ?, ?)
  `).run(id, JSON.stringify(before), JSON.stringify({ reviewStatus: 'needsReview' }));

  res.json({ ok: true });
});

export default router;
