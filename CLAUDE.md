# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

A local-first personal financial planning tool for one user (Windows 11 host). The full build spec is in `personal-financial-planner-plan.md` — read it before implementing anything. This CLAUDE.md summarizes the non-negotiable constraints and architecture for quick orientation.

**Status:** Phases 0–5 are all built out (ingest spine, dashboard, forecast, goals waterfall, calendar/obligations, phone snapshot). The bridge (`bridge/`) is implemented, not just scaffolded — treat it as live code, not a future-phase placeholder (`bridge/README.md` is stale on this point). See `TECH_DEBT.md` for known bugs, security gaps, and deviations from the spec (organized P0–P4 by severity, with file/line references); `BACKLOG.md` for open follow-ups and product ideas.

## Build commands (reference Node/Express stack)

```bash
npm install
node schema/migrate.mjs          # run migrations + seed categories
npm run seed                     # load synthetic fixtures (no bank needed)
node ingest/ingest.mjs --bundle fixtures/seed.json
npm run api                      # starts API at http://127.0.0.1:PORT
npm run dev                      # nodemon; restarts on changes under api/ and core/
npm test                         # unit tests over core/ (pure, fast)
node --test test/forecast.test.mjs   # run a single test file
```

**Real data path** (only after disk encryption is confirmed on):

```bash
node bridge/pull.mjs
node bridge/build-bundle.mjs --mode seed   # first full-history load
# thereafter: run-nightly.cmd via Windows Task Scheduler
```

## Architecture

Three components, all on one Windows 11 host:

- **Bridge** (`bridge/`) — the *only* code that calls financial institutions. `pull.mjs` and `mcp-client.mjs` call the OpenBudget MCP; `build-bundle.mjs` normalizes the pull into an `ImportBundle`; `auth.mjs` handles OpenBudget auth; `calendar.mjs` is the calendar-cost-suggestion scaffold for Phase 4 and is currently unwired (imported by nothing). Runs nightly via Windows Task Scheduler (`run-nightly.cmd`).
- **Ingest** (`ingest/ingest.mjs`) — CLI-only (not an API endpoint). Reads `ImportBundle` JSON, deduplicates against existing rows, writes to SQLite.
- **API server** (`api/server.mjs`) — Express. Currently binds `0.0.0.0` (LAN-exposed, no auth) — this **contradicts** the spec's `127.0.0.1`-only requirement; it's a known, tracked deviation, not the target state. See `TECH_DEBT.md` P0 before touching `server.mjs` or adding a route. Reads/writes SQLite. Serves the web UI (`web/index.html`, `web/snapshot.html`) and JSON endpoints under `api/routes/` (`transactions`, `review`, `dashboard`, `forecast`, `goals`, `obligations`, `snapshot`, `categorize`, `paydates`, `assets`, `cashflow`). Makes **no outbound calls to institutions**.

The UI and all clients call the local API only — never SQLite directly, never the bank.

### The shared planning pipeline (`api/services/planning.mjs`)

`dashboard`, `forecast`, `goals`, and `snapshot` routes all call one function, `getPlanningState()`, rather than each assembling forecast/waterfall data themselves. It runs the full pipeline fresh from SQLite on every call — forecast → waterfall → Safe to Spend, in that order, since each stage feeds the next (waterfall needs the forecast's discretionary number; Safe to Spend needs the waterfall's goal allocations). This replaced an earlier design where `/api/goals` read a *cached* discretionary figure from the last `forecast_snapshot` row and silently fell back to `0` — allocating nothing to every goal — if `/api/forecast` had never been called first. There is no snapshot-caching path anymore; if you're adding a route that needs any of forecast/waterfall/Safe-to-Spend, call `getPlanningState()` rather than reimplementing a slice of it. (The `forecast_snapshots` table is still written by `/api/forecast` for historical tracking, but nothing reads it back as a source of truth.)

**Liquid balance**, one of `getPlanningState()`'s inputs, is not simply "sum of asset accounts." An account counts if `accountSubtype IN ('checking','savings')` (populated by ingest) **unless** overridden per-account by `accounts.includeInLiquidBalance` (migration 013): `NULL` follows the auto rule, `1` always includes, `0` always excludes. The pipeline separately reports whether the figure is *known* — an account the user explicitly excluded is a deliberate `$0`, not a data gap; "unknown" means no account has ever been classified at all (e.g. before a first bridge pull).

## Non-negotiable invariants (§14 of spec)

- **Money is integer cents everywhere.** Never floating point. Dollar display uses integer math.
- **Dates are `YYYY-MM-DD` strings.** Period containment is lexicographic.
- **Dedup key is `(accountId, sourceTransactionId)`** with a DB uniqueness constraint. Ingest reconciles, never overwrites: only refresh machine-owned fields; never clobber user-set category, review status, memo, or goal/event links.
- **Sign convention:** positive = money into the account; negative = money out. Holds for both asset and liability accounts. Verify against a real transaction before trusting any report — aggregators often invert this. **One documented exception:** `accounts.statementBalanceCents` (migration 012) is positive = amount owed, matching `get_liabilities`' own convention — it's a debt amount, not a flow, so don't assume every `*Cents` column follows the flow-sign rule.
- **Transfers and credit-card payments are excluded** from spend totals and the discretionary/surplus calculation (prevents double-counting).
- **A cost is never counted twice:** calendar obligations are de-duped against detected-recurring expenses.
- **The API server never binds to a public port or open LAN** — localhost now, private tunnel (Tailscale/SSH) only when remote clients are added. (Not currently true of `server.mjs` — see Architecture above.)
- **The bridge is the only network-touching code.** The API, UI, and any client never call institutions.
- **PUT routes must preserve fields the client didn't send.** better-sqlite3 binds `undefined` as SQL `NULL` with no error. Several existing PUT handlers (`goals`, `obligations`, `assets`) assign optional columns bare instead of `COALESCE(?, col)`, and a partial update silently nulls out the rest — see `TECH_DEBT.md` P1 for the current live instances before adding a new PUT route or fields to an existing one.

## Core planning logic (`core/` — pure functions, no I/O)

All planning logic lives here and is unit-tested against synthetic fixtures with no database or network. `api/services/planning.mjs` (above) is what wires these together for the API; nothing here touches SQLite directly.

- **`forecast.mjs`** — detects recurring items from ~6 months of history, projects paychecks from biweekly schedule, pulls obligations, builds a day-by-day 90-day timeline, computes the monthly discretionary number (return components, not just the total), flags crunch windows, writes a `forecast_snapshot`.
- **`waterfall.mjs`** — top-down goal allocation: (1) starter buffer → (2) emergency fund → (3) high-APR debts (above ~6–7% APR threshold, decided by `aprBasisPoints`) → (4) sinking/travel/457b in parallel. Computes per-goal ETAs and what-if diffs.
- **`safe-to-spend.mjs`** — one engine backing two "Safe to Spend" figures so they can never disagree: `monthly` (the structural number the waterfall and goal ETAs run on) and `period` (spendable before the next paycheck). Both deduct the full goal-waterfall allocation before reporting what's left — that's what makes the number *safe* rather than just "money in the account." `period` is explicitly `null` (with a reason code, `no-pay-date` or `liquid-balance-unknown`) rather than guessing, when either input isn't known.
- **`dedup.mjs`** — reconcile logic for ingest; diffs machine-owned fields between an existing row and an incoming one.
- **`rules.mjs`** — first-match-wins rule engine for auto-categorization; user rules at priority 0 (ahead of seeds).
- **`spend.mjs`** — sums outflow transactions excluding transfers and credit-card payments; documented as the single defense against double-counting a card purchase + its payment, though the real query-level guard (`isTransfer=0 AND isCreditCardPayment=0`) is hand-copied across every route that aggregates spend rather than routed through this function — see `TECH_DEBT.md` P4 before assuming importing `spend.mjs` is sufficient.
- **`merchant.mjs`** — normalizes raw merchant strings (strips processor prefixes like `SQ *`/`TST *`, trailing entity suffixes, store numbers) for recurring-detection and reconciliation matching.
- **`reconcile.mjs`** — matches calendar obligations to actual transactions by normalized merchant name + proximity in date, never assigning one transaction to two obligations.

The key test the double-counting fixture must assert: a card purchase followed by its payment counts once (the purchase); the payment is excluded from totals.

## The ImportBundle contract (§5 of spec)

The bridge's only output — a versioned JSON document the rest of the system depends on. Fields: `bundleVersion`, `generatedAt`, `mode` (`seed`|`incremental`), `accounts[]`, `transactions[]`. **Verify actual OpenBudget MCP field names and sign convention against a real pull** before trusting the mapping.

## SQLite setup

- WAL mode + `busy_timeout` ~5s (bridge/ingest and API share the same file).
- Schema via numbered, ordered, additive migrations in `schema/migrations/` (currently 001–013). Each file runs via `db.exec()` outside a transaction and is recorded in `_migrations` only after it succeeds — a mid-file failure leaves partial schema with no record, so a re-run then fails on "duplicate column" (see `TECH_DEBT.md` P2). Match existing files' `IF NOT EXISTS` / `ADD COLUMN` style for new ones.
- Required: uniqueness index on `transactions(accountId, sourceTransactionId)`; uniqueness index on `accounts(sourceType, sourceAccountId)`.
- `data/finplan.sqlite`, `.env`, `data/backups/`, and real fixtures are gitignored.

## The `.env` file

Contains only `CATEGORIZER_API_KEY`. Gitignored. Keep the project on C: so Windows disk encryption (BitLocker/Device Encryption) covers it.

## Phased build order

Phase 0 (ingest spine) → Phase 1 (visibility/dashboard) → Phase 2 (forecast) → Phase 3 (goals waterfall) → Phase 4 (calendar layer) → Phase 5 (phone snapshot + consistency). Each phase ends shippable. See spec §12 for acceptance checks per phase. All phases are currently built (see Status above); new work is maintenance, fixes, and additions on top rather than initial construction.

## What is explicitly out of scope

Tax-line mapping, invoicing, double-entry bookkeeping, money movement, cloud sync of financial data, multi-user, telemetry, public port exposure, auto-committing calendar cost estimates.
