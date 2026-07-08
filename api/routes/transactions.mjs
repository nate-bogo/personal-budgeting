import { Router } from 'express';
import db from '../db.mjs';

const router = Router();

router.get('/transactions', (req, res) => {
  const { account, category, status, from, to } = req.query;

  const rows = db.prepare(`
    SELECT
      t.id, t.accountId, COALESCE(a.nickname, a.name) AS accountName, a.accountType, a.lastFour,
      t.sourceTransactionId, t.postedDate, t.amountCents,
      t.merchant, t.normalizedMerchant, t.rawDescription,
      t.categoryId, c.name AS categoryName, c.type AS categoryType,
      t.reviewStatus, t.suggestedCategoryId, t.suggestionSource,
      t.isPending, t.isTransfer, t.isCreditCardPayment
    FROM transactions t
    JOIN  accounts   a ON a.id = t.accountId
    LEFT JOIN categories c ON c.id = t.categoryId
    WHERE 1=1
      AND ((@account  IS NULL) OR t.accountId  = CAST(@account  AS INTEGER))
      AND ((@category IS NULL) OR t.categoryId = CAST(@category AS INTEGER))
      AND ((@status   IS NULL) OR t.reviewStatus = @status)
      AND ((@from     IS NULL) OR t.postedDate >= @from)
      AND ((@to       IS NULL) OR t.postedDate <= @to)
    ORDER BY t.postedDate DESC, t.id DESC
  `).all({
    account:  account  ?? null,
    category: category ?? null,
    status:   status   ?? null,
    from:     from     ?? null,
    to:       to       ?? null,
  });

  res.json(rows);
});

// GET /api/categories — active only by default; ?all=1 for all including inactive
router.get('/categories', (req, res) => {
  const all = req.query.all === '1';
  const rows = all
    ? db.prepare('SELECT id, name, type, isActive FROM categories ORDER BY type, name').all()
    : db.prepare('SELECT id, name, type, isActive FROM categories WHERE isActive=1 ORDER BY type, name').all();
  res.json(rows);
});

router.post('/categories', (req, res) => {
  const { name, type } = req.body;
  if (!name || !type) return res.status(400).json({ error: 'name and type required' });
  if (!['income', 'expense', 'transfer'].includes(type)) {
    return res.status(400).json({ error: 'type must be income, expense, or transfer' });
  }
  try {
    const r = db.prepare('INSERT INTO categories (name, type) VALUES (?, ?)').run(name.trim(), type);
    res.status(201).json(db.prepare('SELECT id, name, type, isActive FROM categories WHERE id=?').get(r.lastInsertRowid));
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(409).json({ error: 'Category name already exists' });
    throw err;
  }
});

router.put('/categories/:id', (req, res) => {
  const { name, isActive } = req.body;
  const { id } = req.params;
  try {
    db.prepare(`
      UPDATE categories
      SET name     = COALESCE(?, name),
          isActive = COALESCE(?, isActive)
      WHERE id = ?
    `).run(name ?? null, isActive ?? null, id);
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(409).json({ error: 'Category name already exists' });
    throw err;
  }
  const cat = db.prepare('SELECT id, name, type, isActive FROM categories WHERE id=?').get(id);
  if (!cat) return res.status(404).json({ error: 'not found' });
  res.json(cat);
});

// PUT /api/accounts/:id — set a display nickname (persists across ingest runs).
router.put('/accounts/:id', (req, res) => {
  const { nickname } = req.body;
  const { id } = req.params;
  db.prepare(`UPDATE accounts SET nickname=? WHERE id=?`).run(
    nickname?.trim() || null,  // empty string clears it → falls back to bank name
    id
  );
  const acct = db.prepare('SELECT id, COALESCE(nickname, name) AS name, nickname, accountType, lastFour FROM accounts WHERE id=?').get(id);
  if (!acct) return res.status(404).json({ error: 'not found' });
  res.json(acct);
});

// DELETE /api/accounts/:id — removes account and all its transactions (for cleaning up test data)
router.delete('/accounts/:id', (req, res) => {
  const { id } = req.params;
  const acct = db.prepare('SELECT id, name FROM accounts WHERE id=?').get(id);
  if (!acct) return res.status(404).json({ error: 'not found' });
  const del = db.transaction(() => {
    const txnCount = db.prepare('DELETE FROM transactions WHERE accountId=?').run(id).changes;
    db.prepare('DELETE FROM accounts WHERE id=?').run(id);
    return txnCount;
  });
  const txnCount = del();
  res.json({ ok: true, deletedTransactions: txnCount });
});

// GET /api/merchants/top?n=50 — top merchants by transaction count (for category assignment)
router.get('/merchants/top', (req, res) => {
  const n = Math.min(parseInt(req.query.n ?? '50', 10), 200);
  const uncategorizedOnly = req.query.uncategorized === '1';
  const rows = db.prepare(`
    SELECT
      COALESCE(normalizedMerchant, merchant) AS merchant,
      COUNT(*) AS txnCount,
      SUM(amountCents) AS totalCents,
      MAX(categoryId) AS categoryId,
      MAX(c.name) AS categoryName
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.categoryId
    WHERE t.isTransfer=0 AND t.isCreditCardPayment=0
      ${uncategorizedOnly ? 'AND t.categoryId IS NULL' : ''}
      AND COALESCE(t.normalizedMerchant, t.merchant) IS NOT NULL
    GROUP BY COALESCE(t.normalizedMerchant, t.merchant)
    ORDER BY txnCount DESC
    LIMIT ?
  `).all(n);
  res.json(rows);
});

export default router;
