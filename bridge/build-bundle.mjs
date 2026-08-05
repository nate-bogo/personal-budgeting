// Normalizes data/raw-dump.json → data/bundle.json (ImportBundle format).
// Usage:
//   node bridge/build-bundle.mjs --mode seed
//   node bridge/build-bundle.mjs --mode incremental

import { readFileSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname  = dirname(fileURLToPath(import.meta.url));
const DATA_DIR   = join(__dirname, '..', 'data');
const DUMP_FILE  = join(DATA_DIR, 'raw-dump.json');
const BUNDLE_FILE = join(DATA_DIR, 'bundle.json');

const mode = (() => {
  const i = process.argv.indexOf('--mode');
  return i !== -1 ? process.argv[i + 1] : 'incremental';
})();

// OpenBudget type → our accountType.
// depository/investment/brokerage = asset; credit/loan = liability.
function mapAccountType(type) {
  return ['credit', 'loan'].includes(type) ? 'liability' : 'asset';
}

// Statement/rate detail from get_liabilities, keyed onto the matching account. Fields are
// optional and additive — an account with no liability record on file (or a depository
// account, which never has one) just gets nulls, same as before this existed.
function mapLiabilityDetail(liability) {
  if (!liability) {
    return { statementBalanceCents: null, statementDueDate: null, minimumPaymentCents: null,
             aprBasisPoints: null, creditLimitCents: null };
  }
  if (liability.type === 'credit') {
    const purchaseApr = (liability.aprs ?? []).find(a => a.aprType === 'purchase_apr');
    return {
      // statementBalanceCents is stored positive = owed (matches get_liabilities), not the
      // "positive = money in" convention transactions use — see schema/migrations/012.
      statementBalanceCents: liability.lastStatementBalance != null
        ? Math.round(liability.lastStatementBalance * 100) : null,
      statementDueDate:    liability.nextPaymentDueDate ?? null,
      minimumPaymentCents: liability.minimumPaymentAmount != null
        ? Math.round(liability.minimumPaymentAmount * 100) : null,
      aprBasisPoints:      purchaseApr ? Math.round(purchaseApr.aprPercentage * 100) : null,
      creditLimitCents:    liability.balanceLimit != null ? Math.round(liability.balanceLimit * 100) : null,
    };
  }
  // Student loan / mortgage: no billing-cycle statement balance the same way a card has one —
  // capture rate and next payment due date only.
  return {
    statementBalanceCents: null,
    statementDueDate:    liability.nextPaymentDueDate ?? null,
    minimumPaymentCents: liability.minimumPaymentAmount != null
      ? Math.round(liability.minimumPaymentAmount * 100) : null,
    aprBasisPoints:      liability.interestRatePercentage != null
      ? Math.round(liability.interestRatePercentage * 100) : null,
    creditLimitCents:    null,
  };
}

// Detect transfer and credit-card-payment flags from Plaid category taxonomy.
// These transactions are excluded from spend totals to prevent double-counting.
function classifyCategory(category, subcategory) {
  const isTransfer =
    category === 'TRANSFER_IN' || category === 'TRANSFER_OUT';
  const isCreditCardPayment =
    subcategory === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT';
  return { isTransfer, isCreditCardPayment };
}

function buildAccounts(raw, liabilities) {
  const liabilityByAccountId = new Map((liabilities ?? []).map(l => [l.accountId, l]));
  return raw.map(a => ({
    sourceAccountId: a.id,           // "ACT-000001"
    name:            a.name,
    institution:     a.institution,
    accountType:     mapAccountType(a.type),
    accountSubtype:  a.subtype ?? null,   // "checking" | "savings" | "credit card" | ...
    lastFour:        a.mask ?? null,
    // normalizedBalance is already positive=asset, negative=liability — matches our sign convention.
    balanceCents:    Math.round(a.normalizedBalance * 100),
    ...mapLiabilityDetail(liabilityByAccountId.get(a.id)),
  }));
}

function buildTransactions(raw) {
  return raw
    .filter(t => !t.ignored)
    .map(t => {
      const { isTransfer, isCreditCardPayment } = classifyCategory(t.category, t.subcategory);
      return {
        sourceTransactionId: t.id,          // "TXN-000001"
        sourceAccountId:     t.account,     // "ACT-000001"
        postedDate:          t.date,        // "YYYY-MM-DD"
        // SIGN FLIP: OpenBudget positive=money-out; our convention positive=money-in.
        amountCents:         Math.round(-t.amount * 100),
        merchant:            t.merchant || t.name,
        rawDescription:      t.name,
        isPending:           t.pending ?? false,
        isTransfer,
        isCreditCardPayment,
      };
    });
}

function main() {
  let dump;
  try {
    dump = JSON.parse(readFileSync(DUMP_FILE, 'utf8'));
  } catch {
    throw new Error('data/raw-dump.json not found — run: node bridge/pull.mjs');
  }

  const accounts     = buildAccounts(dump.accounts, dump.liabilities);
  const transactions = buildTransactions(dump.transactions);

  const bundle = {
    bundleVersion: 1,
    generatedAt:   dump.pulledAt,
    mode,
    accounts,
    transactions,
  };

  writeFileSync(BUNDLE_FILE, JSON.stringify(bundle, null, 2));
  console.log(`✓ bundle.json: ${accounts.length} accounts, ${transactions.length} transactions`);

  // Print sign-convention spot-check so you can verify correctness on first run.
  const purchase = dump.transactions.find(t => t.amount > 1 && !t.pending &&
    !['TRANSFER_IN', 'TRANSFER_OUT'].includes(t.category));
  const deposit  = dump.transactions.find(t => t.amount < -1 && !t.pending);
  if (purchase) {
    const m = transactions.find(t => t.sourceTransactionId === purchase.id);
    console.log(`\nSign check (purchase): "${purchase.merchant || purchase.name}"`);
    console.log(`  OpenBudget amount: +${purchase.amount}  →  amountCents: ${m?.amountCents}  (expected: negative)`);
  }
  if (deposit) {
    const m = transactions.find(t => t.sourceTransactionId === deposit.id);
    console.log(`Sign check (deposit): "${deposit.merchant || deposit.name}"`);
    console.log(`  OpenBudget amount: ${deposit.amount}  →  amountCents: ${m?.amountCents}  (expected: positive)`);
  }
}

main();
