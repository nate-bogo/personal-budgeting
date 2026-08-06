import Database from 'better-sqlite3';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeMerchant } from '../core/merchant.mjs';
import { applyRules } from '../core/rules.mjs';
import { getMachineUpdates } from '../core/dedup.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR  = join(__dirname, '../data');
const DB_PATH   = join(DATA_DIR, 'finplan.sqlite');

const bundleArg = process.argv.indexOf('--bundle');
if (bundleArg === -1 || !process.argv[bundleArg + 1]) {
  console.error('Usage: node ingest/ingest.mjs --bundle <path>');
  process.exit(1);
}

const bundle = JSON.parse(readFileSync(process.argv[bundleArg + 1], 'utf8'));

if (bundle.bundleVersion !== 1) {
  console.error(`Unknown bundleVersion: ${bundle.bundleVersion}`);
  process.exit(1);
}

mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

const rules = db.prepare(
  `SELECT * FROM categorization_rules WHERE enabled=1 ORDER BY priority ASC, id ASC`
).all();

const categories = db.prepare('SELECT * FROM categories').all();

function detectCreditCardPayment(txn, accountType, catType) {
  if (catType !== 'transfer') return false;
  const combined = ((txn.rawDescription ?? '') + ' ' + (txn.merchant ?? '')).toUpperCase();
  if (combined.includes('CREDIT CARD') || combined.includes('AUTOPAY') ||
      combined.includes('PAYMENT THANK YOU')) return true;
  // Positive on a liability = balance payment
  if (accountType === 'liability' && txn.amountCents > 0) return true;
  return false;
}

let imported = 0;
let reconciled = 0;

const run = db.transaction(() => {
  // --- accounts ---
  for (const acct of bundle.accounts) {
    const existing = db.prepare(
      `SELECT id FROM accounts WHERE sourceType='openbudget' AND sourceAccountId=?`
    ).get(acct.sourceAccountId);

    if (!existing) {
      db.prepare(`
        INSERT INTO accounts (name, institution, accountType, sourceType, sourceAccountId, lastFour, lastKnownBalanceCents)
        VALUES (?, ?, ?, 'openbudget', ?, ?, ?)
      `).run(acct.name, acct.institution ?? null, acct.accountType,
             acct.sourceAccountId, acct.lastFour ?? null, acct.balanceCents ?? 0);
    } else {
      // Never overwrite a user-set nickname — only update machine-owned fields.
      db.prepare(`
        UPDATE accounts SET name=?, institution=?, lastFour=?, lastKnownBalanceCents=?,
          updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id=?
      `).run(acct.name, acct.institution ?? null, acct.lastFour ?? null,
             acct.balanceCents ?? 0, existing.id);
    }
  }

  // --- transactions ---
  for (const txn of bundle.transactions) {
    const acct = db.prepare(
      `SELECT id, accountType FROM accounts WHERE sourceType='openbudget' AND sourceAccountId=?`
    ).get(txn.sourceAccountId);

    if (!acct) {
      console.warn(`  warn: unknown account ${txn.sourceAccountId}, skipping ${txn.sourceTransactionId}`);
      continue;
    }

    const normalized = normalizeMerchant(txn.merchant ?? txn.rawDescription ?? '');
    const existing   = db.prepare(
      `SELECT * FROM transactions WHERE accountId=? AND sourceTransactionId=?`
    ).get(acct.id, txn.sourceTransactionId);

    if (!existing) {
      const match  = applyRules(rules, { ...txn, normalizedMerchant: normalized, accountId: acct.id });
      const catId  = match?.categoryId ?? null;
      const cat    = catId ? categories.find(c => c.id === catId) : null;
      const isXfer = cat?.type === 'transfer' ? 1 : 0;
      const isCCP  = detectCreditCardPayment(txn, acct.accountType, cat?.type ?? '') ? 1 : 0;
      const status = catId ? 'approved' : 'needsReview';

      db.prepare(`
        INSERT INTO transactions
          (accountId, sourceTransactionId, postedDate, amountCents, merchant, normalizedMerchant,
           rawDescription, categoryId, suggestedCategoryId, suggestionSource, reviewStatus,
           isPending, isTransfer, isCreditCardPayment, rawImportData)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        acct.id, txn.sourceTransactionId, txn.postedDate, txn.amountCents,
        txn.merchant ?? null, normalized, txn.rawDescription ?? null,
        catId, catId, match ? 'rule' : null,
        status, txn.isPending ? 1 : 0, isXfer, isCCP,
        JSON.stringify(txn)
      );

      if (match) {
        db.prepare('UPDATE categorization_rules SET matchCount=matchCount+1 WHERE id=?').run(match.ruleId);
      }

      imported++;
    } else {
      const updates = getMachineUpdates(existing, txn, normalized);
      if (updates) {
        const sets = Object.keys(updates).filter(k => k !== 'rawImportData')
          .map(k => `${k}=@${k}`).join(', ');
        db.prepare(`
          UPDATE transactions SET ${sets}, rawImportData=@rawImportData,
            updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id=@id
        `).run({ ...updates, id: existing.id });
        reconciled++;
      }
    }
  }
});

run();
console.log(`imported=${imported} reconciled=${reconciled}`);
db.close();
