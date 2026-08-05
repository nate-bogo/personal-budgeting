// Fetches accounts + transactions from OpenBudget MCP → data/raw-dump.json
// Usage:
//   node bridge/pull.mjs --mode seed          # full history (first run)
//   node bridge/pull.mjs --mode incremental   # since last pull (nightly)

import { writeFileSync, existsSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadTokens, initSession, mcpCall } from './mcp-client.mjs';

const __dirname       = dirname(fileURLToPath(import.meta.url));
const DATA_DIR        = join(__dirname, '..', 'data');
const DUMP_FILE       = join(DATA_DIR, 'raw-dump.json');
const LAST_PULL_FILE  = join(DATA_DIR, 'last-pull.json');

const mode = (() => {
  const i = process.argv.indexOf('--mode');
  return i !== -1 ? process.argv[i + 1] : 'incremental';
})();

if (!['seed', 'incremental'].includes(mode)) {
  console.error('--mode must be seed or incremental'); process.exit(1);
}

function resolveStartDate() {
  if (mode === 'seed') return '2020-01-01';
  if (existsSync(LAST_PULL_FILE)) {
    const { lastDate } = JSON.parse(readFileSync(LAST_PULL_FILE, 'utf8'));
    // Overlap 7 days to catch late-posting transactions.
    const d = new Date(lastDate + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 7);
    return d.toISOString().slice(0, 10);
  }
  // No prior pull — default to 90 days back.
  const d = new Date();
  d.setDate(d.getDate() - 90);
  return d.toISOString().slice(0, 10);
}

async function fetchAllTransactions(startDate, accessToken, sessionId) {
  const all   = [];
  let offset  = 0;
  const limit = 100;
  let total   = Infinity;

  while (offset < total) {
    const result = await mcpCall('search_transactions', {
      startDate,
      limit,
      offset,
      sortBy:  'date',
      sortDir: 'asc',
    }, accessToken, sessionId);

    all.push(...result.transactions);
    total = result.totalCount;
    offset += result.transactions.length;
    process.stdout.write(`\r  Transactions: ${all.length}/${total}   `);
    if (result.transactions.length === 0) break;
  }
  process.stdout.write('\n');
  return all;
}

async function main() {
  console.log(`\npull.mjs — mode: ${mode}`);
  const tokens    = await loadTokens();
  console.log('Initializing MCP session…');
  const sessionId = await initSession(tokens.accessToken);
  console.log(`Session: ${sessionId ?? '(stateless)'}`);

  console.log('Fetching accounts…');
  const accountsResult = await mcpCall('list_accounts', {}, tokens.accessToken, sessionId);
  console.log(`  ${accountsResult.accounts.length} accounts`);

  // Statement balance, due date, APR, min payment — needed for Safe to Spend to account for
  // money already owed on a card before the next paycheck. Empty array back is normal for a
  // user with no liability accounts.
  console.log('Fetching liability details…');
  const liabilitiesResult = await mcpCall('get_liabilities', {}, tokens.accessToken, sessionId);
  console.log(`  ${liabilitiesResult.liabilities.length} liabilities`);

  const startDate = resolveStartDate();
  console.log(`Fetching transactions from ${startDate}…`);
  const transactions = await fetchAllTransactions(startDate, tokens.accessToken, sessionId);

  const dump = {
    pulledAt:   new Date().toISOString(),
    mode,
    startDate,
    accounts:   accountsResult.accounts,
    totalNetWorth: accountsResult.totalNetWorth,
    liabilities: liabilitiesResult.liabilities,
    transactions,
  };
  writeFileSync(DUMP_FILE, JSON.stringify(dump, null, 2));
  console.log(`✓ Wrote raw-dump.json (${accountsResult.accounts.length} accounts, ${transactions.length} transactions)`);

  writeFileSync(LAST_PULL_FILE, JSON.stringify({
    lastDate: new Date().toISOString().slice(0, 10),
    mode,
    transactionCount: transactions.length,
  }, null, 2));
}

main().catch(err => { console.error('\nPull failed:', err.message); process.exit(1); });
