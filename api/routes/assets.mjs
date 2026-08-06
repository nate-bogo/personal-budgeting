import { Router } from 'express';
import db from '../db.mjs';

const router = Router();

function getHistory(assetId) {
  return db.prepare(
    'SELECT id, date, balanceCents, notes FROM asset_balance_history WHERE assetId=? ORDER BY date DESC LIMIT 24'
  ).all(assetId);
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

  // Attach balance history (last 24 entries) to each manual asset
  const withHistory = manualAssets.map(a => {
    const history = getHistory(a.id);
    // YTD: balance at or before year start vs current
    const ytdEntry = db.prepare(
      `SELECT balanceCents FROM asset_balance_history WHERE assetId=? AND date<=? ORDER BY date DESC LIMIT 1`
    ).get(a.id, yearStart);
    const yoyEntry = db.prepare(
      `SELECT balanceCents FROM asset_balance_history WHERE assetId=? AND date<=date(?,'-1 year') ORDER BY date DESC LIMIT 1`
    ).get(a.id, today);
    return {
      ...a,
      history,
      ytdStartCents: ytdEntry?.balanceCents ?? null,
      yoyStartCents: yoyEntry?.balanceCents ?? null,
    };
  });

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

// PUT /api/assets/:id
router.put('/assets/:id', (req, res) => {
  const { id } = req.params;
  const {
    name, assetType, accountSubtype, balanceCents, notes,
    interestRateBps, termMonths, minimumPaymentCents, originalBalanceCents, originationDate,
    annualContributionCents, employerContributionCents, isPretax, expectedReturnBps,
  } = req.body;

  db.prepare(`
    UPDATE manual_assets SET
      name                    = COALESCE(?, name),
      assetType               = COALESCE(?, assetType),
      accountSubtype          = ?,
      balanceCents            = COALESCE(?, balanceCents),
      notes                   = ?,
      interestRateBps         = ?,
      termMonths              = ?,
      minimumPaymentCents     = ?,
      originalBalanceCents    = ?,
      originationDate         = ?,
      annualContributionCents      = ?,
      employerContributionCents    = ?,
      isPretax                = COALESCE(?, isPretax),
      expectedReturnBps       = ?,
      updatedAt               = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id = ?
  `).run(
    name ?? null, assetType ?? null, accountSubtype ?? null, balanceCents ?? null, notes ?? null,
    interestRateBps ?? null, termMonths ?? null, minimumPaymentCents ?? null,
    originalBalanceCents ?? null, originationDate ?? null,
    annualContributionCents ?? null, employerContributionCents ?? null,
    isPretax != null ? (isPretax ? 1 : 0) : null,
    expectedReturnBps ?? null, id,
  );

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

// PUT /api/accounts/:id/metadata — update rate/return/contribution metadata on a connected account
router.put('/accounts/:id/metadata', (req, res) => {
  const { id } = req.params;
  const {
    interestRateBps, expectedReturnBps, annualContributionCents, employerContributionCents,
    isPretax, accountSubtype, includeInLiquidBalance,
  } = req.body;
  db.prepare(`
    UPDATE accounts SET
      interestRateBps           = ?,
      expectedReturnBps         = ?,
      annualContributionCents   = ?,
      employerContributionCents = ?,
      isPretax                  = COALESCE(?, isPretax),
      accountSubtype            = ?,
      includeInLiquidBalance    = ?,
      updatedAt                 = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id = ?
  `).run(
    interestRateBps ?? null, expectedReturnBps ?? null,
    annualContributionCents ?? null, employerContributionCents ?? null,
    isPretax != null ? (isPretax ? 1 : 0) : null,
    accountSubtype ?? null,
    // Tri-state: null = auto (follow accountSubtype), 1 = always include, 0 = always exclude.
    includeInLiquidBalance === 1 || includeInLiquidBalance === 0 ? includeInLiquidBalance : null,
    id,
  );
  const acct = db.prepare('SELECT * FROM accounts WHERE id=?').get(id);
  if (!acct) return res.status(404).json({ error: 'not found' });
  res.json(acct);
});

export default router;
