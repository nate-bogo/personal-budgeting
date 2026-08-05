// Auto-categorization via a local LLM (Ollama or any OpenAI-compatible endpoint).
// Configure in .env:
//   LOCAL_LLM_URL=http://localhost:11434/v1   (default: Ollama)
//   LOCAL_LLM_MODEL=llama3.2                  (default)

import { Router } from 'express';
import db from '../db.mjs';
import { applyRules } from '../../core/rules.mjs';
import { asyncHandler } from '../middleware/errors.mjs';
import { SPEND_FILTER_SQL } from '../../core/spend.mjs';

const router = Router();

const LLM_URL   = process.env.LOCAL_LLM_URL   ?? 'http://localhost:11434/v1';
const LLM_MODEL = process.env.LOCAL_LLM_MODEL ?? 'llama3.2';

// GET /api/categorize/status
// Returns model config + count of uncategorized needsReview transactions.
router.get('/categorize/status', asyncHandler(async (req, res) => {
  const pendingCount = db.prepare(`
    SELECT COUNT(*) AS n FROM transactions
    WHERE reviewStatus='needsReview'
      AND categoryId IS NULL
      AND suggestedCategoryId IS NULL
  `).get().n;

  const totalNeedsReview = db.prepare(`
    SELECT COUNT(*) AS n FROM transactions WHERE reviewStatus='needsReview'
  `).get().n;

  // Quick connectivity check — try Ollama's /models endpoint.
  let connected = false;
  let availableModels = [];
  try {
    const r = await fetch(`${LLM_URL}/models`, { signal: AbortSignal.timeout(2000) });
    if (r.ok) {
      const body = await r.json();
      availableModels = (body.data ?? []).map(m => m.id);
      connected = true;
    }
  } catch { /* Ollama not running */ }

  res.json({
    url: LLM_URL,
    model: LLM_MODEL,
    connected,
    availableModels,
    pendingCount,
    totalNeedsReview,
  });
}));

// POST /api/categorize
// Sends uncategorized merchants to the local LLM and writes suggestions back.
router.post('/categorize', asyncHandler(async (req, res) => {
  const { batchSize = 25 } = req.body ?? {};

  // Load categories for the prompt.
  const cats = db.prepare(`SELECT id, name, type FROM categories WHERE isActive=1 ORDER BY type, name`).all();
  if (!cats.length) return res.status(400).json({ error: 'No active categories in database' });

  // Find unique merchants that have no suggestion yet.
  const rows = db.prepare(`
    SELECT DISTINCT
      COALESCE(normalizedMerchant, merchant) AS merchant,
      COUNT(*) AS txnCount
    FROM transactions
    WHERE reviewStatus='needsReview'
      AND categoryId IS NULL
      AND suggestedCategoryId IS NULL
      AND COALESCE(normalizedMerchant, merchant) IS NOT NULL
      AND ${SPEND_FILTER_SQL}
    GROUP BY COALESCE(normalizedMerchant, merchant)
    ORDER BY txnCount DESC
    LIMIT 200
  `).all();

  if (!rows.length) {
    return res.json({ suggested: 0, merchants: 0, message: 'No uncategorized transactions to process' });
  }

  const catList = cats.map(c => `${c.name} (${c.type})`).join(', ');
  const catNames = cats.map(c => c.name.toLowerCase());
  const catByName = Object.fromEntries(cats.map(c => [c.name.toLowerCase(), c]));

  let totalSuggested = 0;
  const errors = [];

  // Process in batches so the prompt stays small.
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    const merchantLines = batch.map(r => `- "${r.merchant}"`).join('\n');

    const prompt = `You are a personal finance categorizer. Categorize each merchant into exactly one category from the list below.

Categories: ${catList}

Merchants to categorize:
${merchantLines}

Rules:
- Payroll, salary, direct deposit → Income (income)
- Credit card payments, bank transfers → Transfer (transfer)
- When unsure, pick the closest match
- Return ONLY valid JSON, no explanation

Return format: {"merchant name": "Category Name", ...}`;

    let parsed = null;
    try {
      const llmRes = await fetch(`${LLM_URL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: LLM_MODEL,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.1,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(60_000),
      });

      if (!llmRes.ok) {
        const errText = await llmRes.text();
        errors.push(`LLM batch ${i}-${i + batch.length}: ${errText.slice(0, 200)}`);
        continue;
      }

      const llmBody = await llmRes.json();
      const content = llmBody.choices?.[0]?.message?.content ?? '';
      parsed = extractJSON(content);
    } catch (err) {
      errors.push(`LLM request failed: ${err.message}`);
      continue;
    }

    if (!parsed) { errors.push(`Could not parse JSON for batch ${i}`); continue; }

    // Apply suggestions to the DB.
    const updateStmt = db.prepare(`
      UPDATE transactions
      SET suggestedCategoryId=?, suggestionSource='model'
      WHERE reviewStatus='needsReview'
        AND categoryId IS NULL
        AND suggestedCategoryId IS NULL
        AND COALESCE(normalizedMerchant, merchant)=?
    `);

    const doUpdate = db.transaction(() => {
      let count = 0;
      for (const [merchant, catName] of Object.entries(parsed)) {
        const cat = bestMatch(catName, catByName, catNames);
        if (!cat) continue;
        const info = updateStmt.run(cat.id, merchant);
        count += info.changes;
      }
      return count;
    });

    totalSuggested += doUpdate();
  }

  res.json({
    suggested: totalSuggested,
    merchants: rows.length,
    errors,
    message: errors.length
      ? `Done with ${errors.length} error(s)`
      : `Suggested categories for ${totalSuggested} transactions across ${rows.length} merchants`,
  });
}));

// POST /api/categorize/generate-categories
// Analyzes actual merchants and asks the LLM to invent personalized category names.
// Returns proposed categories for user review — nothing is written to the DB yet.
router.post('/categorize/generate-categories', asyncHandler(async (req, res) => {
  const merchants = db.prepare(`
    SELECT
      COALESCE(normalizedMerchant, merchant) AS merchant,
      COUNT(*) AS txnCount,
      AVG(amountCents) AS avgAmt
    FROM transactions
    WHERE ${SPEND_FILTER_SQL}
      AND COALESCE(normalizedMerchant, merchant) IS NOT NULL
    GROUP BY COALESCE(normalizedMerchant, merchant)
    ORDER BY txnCount DESC
    LIMIT 100
  `).all();

  if (!merchants.length) {
    return res.json({ categories: [], message: 'No transaction data found' });
  }

  const lines = merchants.map(m =>
    `${m.merchant} (${m.txnCount} txns, ${m.avgAmt < 0 ? 'expense' : 'income'})`
  ).join('\n');

  const prompt = `You are a personal finance expert. Analyze these merchants from someone's real transaction history and create a minimal, practical set of budget categories that fits THEIR specific lifestyle.

Merchants (sorted by frequency):
${lines}

Create 8-15 category names that:
1. Cover their ACTUAL spending patterns (not generic categories)
2. Are specific enough to be meaningful (e.g. "Takeout & Delivery" not just "Food")
3. Include 1-2 income categories if you see income-type merchants
4. Skip categories for things they clearly don't spend on

For each category, list which merchants belong in it.

Return ONLY valid JSON:
{
  "categories": [
    { "name": "Category Name", "type": "expense", "merchants": ["merchant1", "merchant2"] }
  ]
}
Types must be "expense", "income", or "transfer".`;

  try {
    const llmRes = await fetch(`${LLM_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(120_000),
    });

    if (!llmRes.ok) {
      const errText = await llmRes.text();
      return res.status(502).json({ error: `LLM error: ${errText.slice(0, 200)}` });
    }

    const body    = await llmRes.json();
    const content = body.choices?.[0]?.message?.content ?? '';
    const parsed  = extractJSON(content);

    if (!parsed?.categories) {
      return res.status(502).json({ error: 'LLM returned unexpected format' });
    }

    res.json(parsed);
  } catch (err) {
    res.status(502).json({ error: `LLM request failed: ${err.message}` });
  }
}));

// POST /api/categorize/apply-generated
// Applies user-confirmed categories: creates them + assigns matching transactions.
router.post('/categorize/apply-generated', (req, res) => {
  const { categories } = req.body;
  if (!Array.isArray(categories) || !categories.length) {
    return res.status(400).json({ error: 'categories array required' });
  }

  const results = { created: 0, assigned: 0, skipped: 0, errors: [] };

  // Prepared once, reused across every category/merchant instead of re-prepared per iteration —
  // the assignMerchantStmt one in particular used to run inside a loop nested two deep (every
  // merchant of every proposed category).
  const findCategoryStmt   = db.prepare('SELECT id FROM categories WHERE name=?');
  const insertCategoryStmt = db.prepare('INSERT INTO categories (name, type) VALUES (?, ?)');
  const assignMerchantStmt = db.prepare(`
    UPDATE transactions
    SET categoryId=?, updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE COALESCE(normalizedMerchant, merchant)=?
      AND categoryId IS NULL
  `);

  db.transaction(() => {
    for (const cat of categories) {
      const { name, type, merchants = [] } = cat;
      if (!name?.trim() || !['expense', 'income', 'transfer'].includes(type)) {
        results.skipped++;
        continue;
      }

      let catId;
      try {
        const existing = findCategoryStmt.get(name.trim());
        if (existing) {
          catId = existing.id;
        } else {
          const r = insertCategoryStmt.run(name.trim(), type);
          catId = r.lastInsertRowid;
          results.created++;
        }
      } catch (err) {
        results.errors.push(`"${name}": ${err.message}`);
        continue;
      }

      for (const merchant of merchants) {
        const info = assignMerchantStmt.run(catId, merchant);
        results.assigned += info.changes;
      }
    }
  })();

  res.json({ ok: true, ...results });
});

// POST /api/recategorize — re-runs all active rules against uncategorized transactions.
// Safe to call repeatedly; only touches transactions where categoryId IS NULL.
router.post('/recategorize', (req, res) => {
  const rules = db.prepare(`
    SELECT id, priority, method, matchValue, targetCategoryId, enabled
    FROM categorization_rules WHERE enabled=1 ORDER BY priority ASC, id ASC
  `).all();

  const uncategorized = db.prepare(`
    SELECT id, normalizedMerchant, rawDescription, accountId, amountCents
    FROM transactions WHERE categoryId IS NULL AND ${SPEND_FILTER_SQL}
  `).all();

  const update = db.prepare(`
    UPDATE transactions SET categoryId=?, updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?
  `);

  let matched = 0;
  db.transaction(() => {
    for (const txn of uncategorized) {
      const result = applyRules(rules, txn);
      if (result) { update.run(result.categoryId, txn.id); matched++; }
    }
  })();

  res.json({ ok: true, matched, total: uncategorized.length });
});

// Extract the first JSON object from a string (handles LLM preamble/postamble).
function extractJSON(text) {
  const start = text.indexOf('{');
  const end   = text.lastIndexOf('}');
  if (start === -1 || end === -1) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

// Fuzzy-match an LLM-returned category name to our actual categories.
function bestMatch(name, byName, names) {
  const key = String(name ?? '').toLowerCase().trim();
  if (byName[key]) return byName[key];
  // Partial match: LLM said "food & drink" → "dining" etc.
  const partial = names.find(n => key.includes(n) || n.includes(key));
  return partial ? byName[partial] : null;
}

export default router;
