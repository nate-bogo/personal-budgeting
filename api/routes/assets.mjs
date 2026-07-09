import { Router } from 'express';
import db from '../db.mjs';

const router = Router();

// GET /api/assets — bank accounts + manual entries aggregated into balance sheet
router.get('/assets', (req, res) => {
  const bankAccounts = db.prepare(`
    SELECT id, COALESCE(nickname, name) AS name, accountType, lastFour, lastKnownBalanceCents
    FROM accounts ORDER BY accountType, name
  `).all();

  const manualAssets = db.prepare(
    'SELECT id, name, assetType, balanceCents, isLiability, notes, updatedAt FROM manual_assets ORDER BY isLiability, name'
  ).all();

  const LIAB_TYPES = new Set(['credit', 'loan', 'mortgage', 'creditCard']);
  const bankAssets      = bankAccounts.filter(a => !LIAB_TYPES.has(a.accountType));
  const bankLiabilities = bankAccounts.filter(a =>  LIAB_TYPES.has(a.accountType));
  const manualAssetList = manualAssets.filter(a => !a.isLiability);
  const manualLiabList  = manualAssets.filter(a =>  a.isLiability);

  const sum = arr => arr.reduce((s, v) => s + v, 0);

  const totalAssets = sum([
    ...bankAssets.map(a => Math.max(0, a.lastKnownBalanceCents ?? 0)),
    ...manualAssetList.map(a => a.balanceCents),
  ]);
  const totalLiabilities = sum([
    ...bankLiabilities.map(a => Math.abs(a.lastKnownBalanceCents ?? 0)),
    ...manualLiabList.map(a => a.balanceCents),
  ]);

  res.json({
    bankAssets,
    bankLiabilities,
    manualAssets: manualAssetList,
    manualLiabilities: manualLiabList,
    totalAssetsCents:      totalAssets,
    totalLiabilitiesCents: totalLiabilities,
    netWorthCents:         totalAssets - totalLiabilities,
  });
});

// POST /api/assets — add a manual asset or liability
router.post('/assets', (req, res) => {
  const { name, assetType = 'other', balanceCents, isLiability = 0, notes } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  if (!Number.isInteger(balanceCents)) return res.status(400).json({ error: 'balanceCents must be integer' });
  const r = db.prepare(`
    INSERT INTO manual_assets (name, assetType, balanceCents, isLiability, notes)
    VALUES (?, ?, ?, ?, ?)
  `).run(name.trim(), assetType, balanceCents, isLiability ? 1 : 0, notes ?? null);
  res.status(201).json(db.prepare('SELECT * FROM manual_assets WHERE id=?').get(r.lastInsertRowid));
});

// PUT /api/assets/:id
router.put('/assets/:id', (req, res) => {
  const { name, assetType, balanceCents, notes } = req.body;
  const { id } = req.params;
  db.prepare(`
    UPDATE manual_assets
    SET name=COALESCE(?,name), assetType=COALESCE(?,assetType),
        balanceCents=COALESCE(?,balanceCents), notes=COALESCE(?,notes),
        updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id=?
  `).run(name ?? null, assetType ?? null, balanceCents ?? null, notes ?? null, id);
  const asset = db.prepare('SELECT * FROM manual_assets WHERE id=?').get(id);
  if (!asset) return res.status(404).json({ error: 'not found' });
  res.json(asset);
});

// DELETE /api/assets/:id
router.delete('/assets/:id', (req, res) => {
  const { id } = req.params;
  const asset = db.prepare('SELECT id FROM manual_assets WHERE id=?').get(id);
  if (!asset) return res.status(404).json({ error: 'not found' });
  db.prepare('DELETE FROM manual_assets WHERE id=?').run(id);
  res.json({ ok: true });
});

export default router;
