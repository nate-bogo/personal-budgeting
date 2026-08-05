import { Router } from 'express';
import db from '../db.mjs';
import { buildPatch } from '../lib/patch.mjs';

const router = Router();

// Batches the per-asset history/YTD/YoY lookups GET /assets used to run inside a .map() (3
// queries × N manual assets) into 3 total queries using window functions, keyed by assetId.
// Empty `ids` short-circuits before hitting SQLite — `IN ()` with no values is a syntax error.
function getHistoryBatch(ids, today, yearStart) {
  const empty = { historyByAsset: new Map(), ytdByAsset: new Map(), yoyByAsset: new Map() };
  if (ids.length === 0) return empty;

  const placeholders = ids.map(() => '?').join(',');

  const historyRows = db.prepare(`
    SELECT assetId, id, date, balanceCents, notes FROM (
      SELECT assetId, id, date, balanceCents, notes,
             ROW_NUMBER() OVER (PARTITION BY assetId ORDER BY date DESC) AS rn
      FROM asset_balance_history WHERE assetId IN (${placeholders})
    ) WHERE rn <= 24
    ORDER BY assetId, date DESC
  `).all(...ids);

  const ytdRows = db.prepare(`
    SELECT assetId, balanceCents FROM (
      SELECT assetId, balanceCents,
             ROW_NUMBER() OVER (PARTITION BY assetId ORDER BY date DESC) AS rn
      FROM asset_balance_history WHERE assetId IN (${placeholders}) AND date <= ?
    ) WHERE rn = 1
  `).all(...ids, yearStart);

  const yoyRows = db.prepare(`
    SELECT assetId, balanceCents FROM (
      SELECT assetId, balanceCents,
             ROW_NUMBER() OVER (PARTITION BY assetId ORDER BY date DESC) AS rn
      FROM asset_balance_history WHERE assetId IN (${placeholders}) AND date <= date(?,'-1 year')
    ) WHERE rn = 1
  `).all(...ids, today);

  const historyByAsset = new Map();
  for (const row of historyRows) {
    if (!historyByAsset.has(row.assetId)) historyByAsset.set(row.assetId, []);
    historyByAsset.get(row.assetId).push({ id: row.id, date: row.date, balanceCents: row.balanceCents, notes: row.notes });
  }
  const ytdByAsset = new Map(ytdRows.map(r => [r.assetId, r.balanceCents]));
  const yoyByAsset = new Map(yoyRows.map(r => [r.assetId, r.balanceCents]));

  return { historyByAsset, ytdByAsset, yoyByAsset };
}

// GET /api/assets — full balance sheet with history summaries
router.get('/assets', (req, res) => {
  const today     = new Date().toISOString().slice(0, 10);
  const yearStart = `${today.slice(0, 4)}-01-01`;

  const bankAccounts = db.prepare(`
    SELECT id, COALESCE(nickname, name) AS name, accountType, institution, lastFour, lastKnownBalanceCents,
           interestRateBps, expectedReturnBps, annualContributionCents, employerContributionCents,
           isPretax, accountSubtype, includeInLiquidBalance
    FROM accounts WHERE isHidden=0 ORDER BY accountType, COALESCE(nickname, name)
  `).all();

  const manualAssets = db.prepare(`
    SELECT id, name, assetType, accountSubtype, balanceCents, isLiability, notes, updatedAt,
           interestRateBps, termMonths, minimumPaymentCents, originalBalanceCents, originationDate,
           annualContributionCents, employerContributionCents, isPretax, expectedReturnBps
    FROM manual_assets ORDER BY isLiability, name
  `).all();

  // Attach balance history (last 24 entries) + YTD/YoY starting balances to each manual asset.
  // Previously 3 queries per asset inside this .map() (N+1); now 3 total queries regardless of
  // how many manual assets there are — see getHistoryBatch above.
  const { historyByAsset, ytdByAsset, yoyByAsset } =
    getHistoryBatch(manualAssets.map(a => a.id), today, yearStart);
  const withHistory = manualAssets.map(a => ({
    ...a,
    history: historyByAsset.get(a.id) ?? [],
    ytdStartCents: ytdByAsset.get(a.id) ?? null,
    yoyStartCents: yoyByAsset.get(a.id) ?? null,
  }));

  const bankAssets      = bankAccounts.filter(a => a.accountType === 'asset');
  const bankLiabilities = bankAccounts.filter(a => a.accountType === 'liability');
  const manualAssetList = withHistory.filter(a => !a.isLiability);
  const manualLiabList  = withHistory.filter(a =>  a.isLiability);

  const sum = arr => arr.reduce((s, v) => s + v, 0);
  const totalAssets = sum([
    ...bankAssets.map(a => Math.max(0, a.lastKnownBalanceCents ?? 0)),
    ...manualAssetList.map(a => a.balanceCents),
  ]);
  const totalLiabilities = sum([
    ...bankLiabilities.map(a => Math.abs(a.lastKnownBalanceCents ?? 0)),
    ...manualLiabList.map(a => a.balanceCents),
  ]);

  // YTD net worth change from manual assets that have history
  const ytdChangeCents = manualAssetList.reduce((s, a) => {
    if (a.ytdStartCents == null) return s;
    return s + (a.balanceCents - a.ytdStartCents);
  }, 0) + manualLiabList.reduce((s, a) => {
    if (a.ytdStartCents == null) return s;
    return s - (a.balanceCents - a.ytdStartCents); // liability decrease = positive net worth change
  }, 0);

  res.json({
    bankAssets, bankLiabilities,
    manualAssets: manualAssetList, manualLiabilities: manualLiabList,
    totalAssetsCents:      totalAssets,
    totalLiabilitiesCents: totalLiabilities,
    netWorthCents:         totalAssets - totalLiabilities,
    ytdChangeCents:        ytdChangeCents || null,
  });
});

// POST /api/assets — add a manual asset or liability
router.post('/assets', (req, res) => {
  const {
    name, assetType = 'other', accountSubtype, balanceCents, isLiability = 0, notes,
    interestRateBps, termMonths, minimumPaymentCents, originalBalanceCents, originationDate,
    annualContributionCents, employerContributionCents, isPretax = 0, expectedReturnBps,
  } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  if (!Number.isInteger(balanceCents)) return res.status(400).json({ error: 'balanceCents must be integer' });

  const r = db.prepare(`
    INSERT INTO manual_assets (
      name, assetType, accountSubtype, balanceCents, isLiability, notes,
      interestRateBps, termMonths, minimumPaymentCents, originalBalanceCents, originationDate,
      annualContributionCents, employerContributionCents, isPretax, expectedReturnBps
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    name.trim(), assetType, accountSubtype ?? null, balanceCents, isLiability ? 1 : 0, notes ?? null,
    interestRateBps ?? null, termMonths ?? null, minimumPaymentCents ?? null,
    originalBalanceCents ?? null, originationDate ?? null,
    annualContributionCents ?? null, employerContributionCents ?? null,
    isPretax ? 1 : 0, expectedReturnBps ?? null,
  );

  // Auto-log the opening balance in history
  db.prepare(
    `INSERT INTO asset_balance_history (assetId, date, balanceCents, notes) VALUES (?,?,?,'opening balance')`
  ).run(r.lastInsertRowid, new Date().toISOString().slice(0, 10), balanceCents);

  res.status(201).json(db.prepare('SELECT * FROM manual_assets WHERE id=?').get(r.lastInsertRowid));
});

// PUT /api/assets/:id — only columns present in req.body are touched (see api/lib/patch.mjs).
// Previously most of these 10+ fields bound bare, silently wiping any field the caller omitted.
router.put('/assets/:id', (req, res) => {
  const { id } = req.params;
  const { sets, params } = buildPatch(req.body, [
    'name', 'assetType', 'accountSubtype', 'balanceCents', 'notes',
    'interestRateBps', 'termMonths', 'minimumPaymentCents', 'originalBalanceCents', 'originationDate',
    'annualContributionCents', 'employerContributionCents',
    ['isPretax', v => (v ? 1 : 0)],
    'expectedReturnBps',
  ]);
  sets.push(`updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);

  db.prepare(`UPDATE manual_assets SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);

  const asset = db.prepare('SELECT * FROM manual_assets WHERE id=?').get(id);
  if (!asset) return res.status(404).json({ error: 'not found' });
  res.json(asset);
});

// DELETE /api/assets/:id
router.delete('/assets/:id', (req, res) => {
  const { id } = req.params;
  if (!db.prepare('SELECT id FROM manual_assets WHERE id=?').get(id)) {
    return res.status(404).json({ error: 'not found' });
  }
  db.prepare('DELETE FROM manual_assets WHERE id=?').run(id);
  res.json({ ok: true });
});

// POST /api/assets/:id/history — log a balance snapshot
router.post('/assets/:id/history', (req, res) => {
  const { id } = req.params;
  const { date, balanceCents, notes } = req.body;
  if (!date || balanceCents == null) return res.status(400).json({ error: 'date and balanceCents required' });
  if (!db.prepare('SELECT id FROM manual_assets WHERE id=?').get(id)) {
    return res.status(404).json({ error: 'asset not found' });
  }
  const r = db.prepare(
    'INSERT INTO asset_balance_history (assetId, date, balanceCents, notes) VALUES (?,?,?,?)'
  ).run(id, date, balanceCents, notes ?? null);

  // Also update current balance to the latest logged value
  db.prepare(`
    UPDATE manual_assets SET balanceCents=?, updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?
  `).run(balanceCents, id);

  res.status(201).json(db.prepare('SELECT * FROM asset_balance_history WHERE id=?').get(r.lastInsertRowid));
});

// DELETE /api/assets/:id/history/:hid
router.delete('/assets/:id/history/:hid', (req, res) => {
  db.prepare('DELETE FROM asset_balance_history WHERE id=? AND assetId=?').run(req.params.hid, req.params.id);
  res.json({ ok: true });
});

// PUT /api/accounts/:id/metadata — update rate/return/contribution metadata on a connected
// account. Only columns present in req.body are touched (see api/lib/patch.mjs). This is the
// route TECH_DEBT.md's live repro was against: a body containing only
// {"includeInLiquidBalance":0} used to silently wipe accountSubtype back to NULL because that
// field bound bare with no COALESCE, unlike isPretax on the same route.
router.put('/accounts/:id/metadata', (req, res) => {
  const { id } = req.params;
  const { sets, params } = buildPatch(req.body, [
    'interestRateBps', 'expectedReturnBps', 'annualContributionCents', 'employerContributionCents',
    ['isPretax', v => (v ? 1 : 0)],
    'accountSubtype',
    // Tri-state: null = auto (follow accountSubtype), 1 = always include, 0 = always exclude.
    // Only meaningful values pass through; anything else sent explicitly still clears to auto.
    ['includeInLiquidBalance', v => (v === 1 || v === 0 ? v : null)],
  ]);
  if (sets.length) {
    sets.push(`updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
    db.prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
  }
  const acct = db.prepare('SELECT * FROM accounts WHERE id=?').get(id);
  if (!acct) return res.status(404).json({ error: 'not found' });
  res.json(acct);
});

export default router;
