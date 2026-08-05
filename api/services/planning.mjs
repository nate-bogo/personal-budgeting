// Shared planning pipeline: forecast -> waterfall -> safe-to-spend, computed once and reused
// by every route that needs any part of it (forecast, goals, snapshot, dashboard).
//
// This resolves what used to be a circular dependency spread across routes: the waterfall
// needs the forecast's discretionary number, and Safe to Spend needs the waterfall's goal
// allocations. Previously /api/goals read a *cached* discretionary figure from the last
// forecast_snapshot row and fell back to 0 if /api/forecast had never been called — silently
// allocating nothing to every goal and leaving the phone snapshot blank. Computing all three
// stages fresh, in order, on every call removes that stale/zero fallback entirely.
import db from '../db.mjs';
import { buildForecast } from '../../core/forecast.mjs';
import { runWaterfall } from '../../core/waterfall.mjs';
import { computeSafeToSpend } from '../../core/safe-to-spend.mjs';
import { SPEND_FILTER_SQL } from '../../core/spend.mjs';

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}

// Checking + savings by default (excludes brokerage/retirement — not spendable cash — and,
// since accountType is 'asset', excludes card/loan balances too — those are debt, not balance).
// `includeInLiquidBalance` lets that default be overridden per account (see migration 013):
// NULL follows the auto rule, 1 always counts an asset account in, 0 always excludes it —
// e.g. a savings account earmarked for something else that shouldn't read as spendable, or an
// account whose subtype the bank reports oddly but should still count.
//
// Also reports whether the figure is *known*. This is deliberately a separate check from "did
// anything match the inclusion criteria" — an account the user explicitly excluded is still a
// known, deliberate $0 contribution, not an unknown one. "Unknown" should only mean "there is
// no basis at all to judge this account's liquidity" — i.e. accountSubtype was never populated
// (before a first bridge pull — see bridge/build-bundle.mjs) *and* nothing was manually
// overridden either way. Conflating "explicitly excluded" with "unknown" would make excluding
// your only qualifying account look like a data gap instead of the choice it is.
function getLiquidBalance() {
  const included = db.prepare(`
    SELECT COALESCE(SUM(lastKnownBalanceCents), 0) AS total
    FROM accounts
    WHERE accountType = 'asset' AND isHidden = 0
      AND (
        includeInLiquidBalance = 1
        OR (includeInLiquidBalance IS NULL AND accountSubtype IN ('checking', 'savings'))
      )
  `).get();

  const known = db.prepare(`
    SELECT COUNT(*) AS n
    FROM accounts
    WHERE accountType = 'asset' AND isHidden = 0
      AND (accountSubtype IN ('checking', 'savings') OR includeInLiquidBalance IS NOT NULL)
  `).get();

  return { liquidBalanceCents: included.total, liquidBalanceKnown: known.n > 0 };
}

// The Safe to Spend / crunch-window "floor" is exactly the active Starter Buffer goal's
// target — not a separately tracked settings value. There is deliberately no fallback: if the
// user deletes their buffer goal, there is no floor, full stop, rather than a settings value
// quietly persisting as a ghost of a goal that no longer exists. Sums targetCents across all
// active 'buffer'-type goals in case there's ever more than one.
function getBufferCents(goals) {
  return goals
    .filter(g => g.type === 'buffer' && g.status === 'active' && g.targetCents !== null)
    .reduce((s, g) => s + g.targetCents, 0);
}

// Last real transaction on file, and the last time any account row was touched by ingest
// (accounts.updatedAt is already refreshed on every ingest run — see ingest/ingest.mjs).
// Together these tell a user "is this stale?" without guessing: a recent updatedAt with an
// old dataAsOf means the bank simply hasn't posted anything new; an old updatedAt means the
// bridge itself hasn't run.
function getDataFreshness() {
  const txn = db.prepare('SELECT MAX(postedDate) AS d FROM transactions').get();
  const acct = db.prepare(`SELECT MAX(updatedAt) AS t FROM accounts WHERE isHidden = 0`).get();
  return { dataAsOf: txn.d ?? null, lastSyncedAt: acct.t ?? null };
}

// Sums unpaid statement balances across every liability account that has one on file, using
// the earliest statement due date across them. That's a conservative simplification for a
// multi-card household: the full combined balance gets flagged against Safe to Spend as soon
// as *any* card's due date falls inside the period, rather than modeling each card's own timing.
function getCardStatement() {
  const rows = db.prepare(`
    SELECT statementBalanceCents, statementDueDate
    FROM accounts
    WHERE accountType = 'liability'
      AND statementBalanceCents IS NOT NULL
      AND statementDueDate IS NOT NULL
  `).all();
  if (rows.length === 0) return { cardStatementBalanceCents: 0, cardStatementDueDate: null };
  return {
    cardStatementBalanceCents: rows.reduce((s, r) => s + r.statementBalanceCents, 0),
    cardStatementDueDate: rows.map(r => r.statementDueDate).sort()[0],
  };
}

// Manually-entered debts (student loans, etc.) plus liability accounts carrying an APR,
// unioned in so the waterfall's >600bps rule can see card/loan debt pulled from the bank too.
// Before this, a credit card could sit at 26% APR and never enter the waterfall at all —
// invisible to the >600bps rule, so a 6.5% student loan (correctly, level 3) got funded ahead
// of a much more expensive balance that simply wasn't in the `debts` table. This is a
// read-only union at query time: nothing is written back to `debts`, and the synthetic
// `account-<id>` id can never collide with a real debts.id.
function getDebts() {
  const manual = db.prepare('SELECT * FROM debts ORDER BY aprBasisPoints DESC, id').all();

  const liabilityAccounts = db.prepare(`
    SELECT id, COALESCE(nickname, name) AS name, lastKnownBalanceCents, aprBasisPoints, minimumPaymentCents
    FROM accounts
    WHERE accountType = 'liability' AND isHidden = 0
      AND aprBasisPoints IS NOT NULL AND aprBasisPoints > 0
  `).all();

  const fromAccounts = liabilityAccounts.map(a => ({
    id:              `account-${a.id}`,
    name:            a.name,
    // lastKnownBalanceCents is negative for a liability (our sign convention); debts.balanceCents
    // is a positive amount owed.
    balanceCents:    Math.abs(a.lastKnownBalanceCents),
    aprBasisPoints:  a.aprBasisPoints,
    minPaymentCents: a.minimumPaymentCents ?? 0,
  }));

  return [...manual, ...fromAccounts].sort((a, b) => b.aprBasisPoints - a.aprBasisPoints);
}

// Short-TTL memoization: the 400-day transaction scan + recurring detection + waterfall + Safe
// to Spend used to run fresh on every call, and /api/dashboard alone triggers it alongside ~7
// other queries — fine at current data volume, but the 400-day window grows unbounded over time.
// Keyed on MAX(updatedAt) across transactions/accounts (both refreshed by every ingest run, in
// this process or the separate bridge/ingest CLI process — see ingest/ingest.mjs) plus
// horizonDays, so an ingest between calls is picked up on the very next call rather than waiting
// out the TTL. goals/debts/obligations have no updatedAt column, so their mutation routes
// (api/routes/goals.mjs, api/routes/obligations.mjs) call invalidatePlanningCache() directly
// instead — the TTL alone would otherwise let an edit go unreflected for up to CACHE_TTL_MS.
const CACHE_TTL_MS = 5000;
let cache = null; // { key, expiresAt, value }

export function invalidatePlanningCache() {
  cache = null;
}

function computeCacheKey(horizonDays) {
  const txn  = db.prepare('SELECT MAX(updatedAt) AS t FROM transactions').get().t ?? '';
  const acct = db.prepare('SELECT MAX(updatedAt) AS t FROM accounts').get().t ?? '';
  return `${txn}|${acct}|${horizonDays}`;
}

// Runs the full pipeline fresh from the DB, unless a cached result for the same inputs is still
// within its TTL. The forecast_snapshots table is still written, but only by POST-ish reads on
// /api/forecast itself (see routes/forecast.mjs), for historical tracking, not as this
// function's source of truth.
export function getPlanningState({ horizonDaysOverride } = {}) {
  const today = todayStr();
  const S = getSettings();

  const horizonDays = horizonDaysOverride ?? parseInt(S['forecast.horizonDays'] ?? '90', 10);

  const cacheKey = computeCacheKey(horizonDays);
  if (cache && cache.key === cacheKey && Date.now() < cache.expiresAt) {
    return cache.value;
  }

  // Fetched early (rather than alongside debts/waterfall below) because bufferCents — derived
  // from it — is needed by buildForecast() first.
  const goals = db.prepare('SELECT * FROM goals ORDER BY priority, id').all();
  const bufferCents = getBufferCents(goals);

  // 400 days back, not 180 — an annual bill needs 2 occurrences to be detected as recurring,
  // which requires seeing past a full year. See core/forecast.mjs for the amortization math.
  const transactions = db.prepare(`
    SELECT normalizedMerchant, merchant, amountCents, postedDate,
           categoryId, isTransfer, isCreditCardPayment, isPending
    FROM transactions
    WHERE postedDate >= date(?, '-400 days')
      AND ${SPEND_FILTER_SQL}
    ORDER BY postedDate ASC
  `).all(today);

  const obligations = db.prepare(`
    SELECT id, name, date, typicalCents, linkedGoalId, source, confirmed
    FROM obligations
    WHERE date >= ?
    ORDER BY date ASC
  `).all(today);

  const payDateRows = db.prepare(
    `SELECT date FROM pay_dates WHERE date > ? ORDER BY date ASC`
  ).all(today);

  const { liquidBalanceCents, liquidBalanceKnown } = getLiquidBalance();
  const dataFreshness = getDataFreshness();

  const forecast = buildForecast({
    transactions,
    paycheckConfig: {
      anchorDate:  S['paycheck.anchorDate'] ?? today,
      amountCents: parseInt(S['paycheck.amountCents'] ?? '0', 10),
      periodDays:  parseInt(S['paycheck.periodDays']  ?? '14', 10),
    },
    officialPayDates: payDateRows.map(r => r.date),
    obligations,
    currentBalanceCents: liquidBalanceCents,
    horizonDays,
    bufferCents,
    todayDate: today,
  });

  const debts = getDebts();
  const waterfall = runWaterfall({
    goals,
    debts,
    discretionaryCents: forecast.discretionary.monthlyDiscretionaryCents,
    aprThresholdBasisPoints: 600,
  });
  const goalAllocationsCents = waterfall.allocations.reduce((s, a) => s + a.allocatedCents, 0);

  const { cardStatementBalanceCents, cardStatementDueDate } = getCardStatement();
  const nextPaycheckDate = forecast.projectedPaychecks[0]?.date ?? null;

  const safeToSpend = computeSafeToSpend({
    timeline:      forecast.timeline,
    discretionary: forecast.discretionary,
    liquidBalanceCents,
    liquidBalanceKnown,
    cardStatementBalanceCents,
    cardStatementDueDate,
    goalAllocationsCents,
    bufferCents,
    todayDate: today,
    nextPaycheckDate,
  });

  const result = {
    today,
    horizonDays,
    bufferCents,
    liquidBalanceCents,
    liquidBalanceKnown,
    dataFreshness,
    forecast,
    goals,
    debts,
    waterfall,
    goalAllocationsCents,
    safeToSpend,
  };
  cache = { key: cacheKey, expiresAt: Date.now() + CACHE_TTL_MS, value: result };
  return result;
}
