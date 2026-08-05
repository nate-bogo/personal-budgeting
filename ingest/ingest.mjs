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

// Prepared once, reused across every row instead of re-parsed per iteration.
const findAccountStmt   = db.prepare(`SELECT id FROM accounts WHERE sourceType='openbudget' AND sourceAccountId=?`);
const insertAccountStmt = db.prepare(`
  INSERT INTO accounts (name, institution, accountType, accountSubtype, sourceType, sourceAccountId,
    lastFour, lastKnownBalanceCents, statementBalanceCents, statementDueDate, minimumPaymentCents,
    aprBasisPoints, creditLimitCents)
  VALUES (?, ?, ?, ?, 'openbudget', ?, ?, ?, ?, ?, ?, ?, ?)
`);
const updateAccountStmt = db.prepare(`
  UPDATE accounts SET name=?, institution=?, accountSubtype=?, lastFour=?, lastKnownBalanceCents=?,
    statementBalanceCents=?, statementDueDate=?, minimumPaymentCents=?, aprBasisPoints=?, creditLimitCents=?,
    updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE id=?
`);
const insertTxnStmt = db.prepare(`
  INSERT INTO transactions
    (accountId, sourceTransactionId, postedDate, amountCents, merchant, normalizedMerchant,
     rawDescription, categoryId, suggestedCategoryId, suggestionSource, reviewStatus,
     isPending, isTransfer, isCreditCardPayment, rawImportData)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const bumpRuleMatchStmt = db.prepare('UPDATE categorization_rules SET matchCount=matchCount+1 WHERE id=?');

// The reconcile-update statement's SET clause depends on which machine-owned fields actually
// changed (getMachineUpdates), so it can't be hoisted as a single statement like the others
// above — but the same *set* of changed columns recurs constantly across rows (e.g. every
// balance-only update from a routine pull touches the same fields), so a small cache keyed by
// the exact SET-clause string still avoids re-preparing on every row, which .prepare() inside
// the loop used to do unconditionally.
const updateTxnStmtCache = new Map();
function getUpdateTxnStmt(sets) {
  let stmt = updateTxnStmtCache.get(sets);
  if (!stmt) {
    stmt = db.prepare(`
      UPDATE transactions SET ${sets}, rawImportData=@rawImportData,
        updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id=@id
    `);
    updateTxnStmtCache.set(sets, stmt);
  }
  return stmt;
}

const run = db.transaction(() => {
  // --- accounts ---
  // accountId keyed by sourceAccountId so the transaction loop below never re-queries it.
  const accountsById = new Map();
  for (const acct of bundle.accounts) {
    const existing = findAccountStmt.get(acct.sourceAccountId);

    if (!existing) {
      const r = insertAccountStmt.run(acct.name, acct.institution ?? null, acct.accountType,
             acct.accountSubtype ?? null, acct.sourceAccountId, acct.lastFour ?? null, acct.balanceCents ?? 0,
             acct.statementBalanceCents ?? null, acct.statementDueDate ?? null, acct.minimumPaymentCents ?? null,
             acct.aprBasisPoints ?? null, acct.creditLimitCents ?? null);
      accountsById.set(acct.sourceAccountId, { id: r.lastInsertRowid, accountType: acct.accountType });
    } else {
      // Never overwrite a user-set nickname — only update machine-owned fields.
      updateAccountStmt.run(acct.name, acct.institution ?? null, acct.accountSubtype ?? null, acct.lastFour ?? null,
             acct.balanceCents ?? 0, acct.statementBalanceCents ?? null, acct.statementDueDate ?? null,
             acct.minimumPaymentCents ?? null, acct.aprBasisPoints ?? null, acct.creditLimitCents ?? null,
             existing.id);
      accountsById.set(acct.sourceAccountId, { id: existing.id, accountType: acct.accountType });
    }
  }

  // Preload existing transactions for the accounts touched by this bundle so the dedup
  // check is a Map lookup instead of a query per row.
  const existingTxns = new Map();
  for (const { id: accountId } of accountsById.values()) {
    for (const row of db.prepare('SELECT * FROM transactions WHERE accountId=?').all(accountId)) {
      existingTxns.set(`${row.accountId}:${row.sourceTransactionId}`, row);
    }
  }

  // --- transactions ---
  for (const txn of bundle.transactions) {
    const acct = accountsById.get(txn.sourceAccountId);

    if (!acct) {
      console.warn(`  warn: unknown account ${txn.sourceAccountId}, skipping ${txn.sourceTransactionId}`);
      continue;
    }

    const normalized = normalizeMerchant(txn.merchant ?? txn.rawDescription ?? '');
    const existing   = existingTxns.get(`${acct.id}:${txn.sourceTransactionId}`);

    if (!existing) {
      const match  = applyRules(rules, { ...txn, normalizedMerchant: normalized, accountId: acct.id });
      const catId  = match?.categoryId ?? null;
      const cat    = catId ? categories.find(c => c.id === catId) : null;
      const isXfer = cat?.type === 'transfer' ? 1 : 0;
      const isCCP  = detectCreditCardPayment(txn, acct.accountType, cat?.type ?? '') ? 1 : 0;
      const status = catId ? 'approved' : 'needsReview';

      insertTxnStmt.run(
        acct.id, txn.sourceTransactionId, txn.postedDate, txn.amountCents,
        txn.merchant ?? null, normalized, txn.rawDescription ?? null,
        catId, catId, match ? 'rule' : null,
        status, txn.isPending ? 1 : 0, isXfer, isCCP,
        JSON.stringify(txn)
      );

      if (match) {
        bumpRuleMatchStmt.run(match.ruleId);
      }

      imported++;
    } else {
      const updates = getMachineUpdates(existing, txn, normalized);
      if (updates) {
        const sets = Object.keys(updates).filter(k => k !== 'rawImportData')
          .map(k => `${k}=@${k}`).join(', ');
        getUpdateTxnStmt(sets).run({ ...updates, id: existing.id });
        reconciled++;
      }
    }
  }
});

run();
console.log(`imported=${imported} reconciled=${reconciled}`);
db.close();
