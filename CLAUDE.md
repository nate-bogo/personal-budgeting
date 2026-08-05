# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

A local-first personal financial planning tool for one user (Windows 11 host). The full build spec is in `personal-financial-planner-plan.md` — read it before implementing anything. This CLAUDE.md summarizes the non-negotiable constraints and architecture for quick orientation.

**Status:** Phases 0–5 are all built out (ingest spine, dashboard, forecast, goals waterfall, calendar/obligations, phone snapshot). The bridge (`bridge/`) is implemented, not just scaffolded — treat it as live code, not a future-phase placeholder. See `TECH_DEBT.md` for known technical issues and `BACKLOG.md` for known deviations, open follow-ups, and product ideas.

## Build commands (reference Node/Express stack)

```bash
npm install
node schema/migrate.mjs          # run migrations + seed categories/pay-dates
npm run seed                     # ingest fixtures/seed.json, then seed demo goals/debts/settings
                                  # (schema/seed-demo-data.mjs) — no bank needed
npm run api                      # starts API at http://0.0.0.0:PORT — requires API_SHARED_SECRET
                                  # in .env (server refuses to start without it); open
                                  # http://127.0.0.1:PORT/?k=<secret> once to persist it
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

- **Bridge** (`bridge/`) — the *only* code that calls financial institutions. `pull.mjs` and `mcp-client.mjs` call the OpenBudget MCP; `build-bundle.mjs` normalizes the pull into an `ImportBundle`; `auth.mjs` handles OpenBudget auth; `backup.mjs` runs the pre-ingest database backup. Runs nightly via Windows Task Scheduler (`run-nightly.cmd`). The Phase 4 calendar-cost-suggestion scaffold (`calendar.mjs`) was removed as dead code — see `BACKLOG.md` for the design note if it's revived.
- **Ingest** (`ingest/ingest.mjs`) — CLI-only (not an API endpoint). Reads `ImportBundle` JSON, deduplicates against existing rows, writes to SQLite.
- **API server** (`api/server.mjs`) — Express, binds `0.0.0.0` (the LAN) so the phone snapshot works over plain wifi. Every `/api/*` route is gated by `api/middleware/auth.mjs`: a shared secret from `.env` (`API_SHARED_SECRET`), required via `X-Api-Key` header or `?k=` query param, checked with a constant-time compare. The server refuses to start at all if the secret isn't configured — see `requireConfiguredSecret()` in that file. This is a single-user shared secret, not real auth (no sessions, no rate limiting, no CORS policy) — a private tunnel (Tailscale/SSH) is still the stronger option if remote clients are ever added. Static files and the `/snapshot` page shell are served unauthenticated (they hold no data); all data flows through the gated `/api`. Reads/writes SQLite. Serves the web UI (`web/index.html`, `web/snapshot.html`) and JSON endpoints under `api/routes/` (`transactions`, `review`, `dashboard`, `forecast`, `goals`, `obligations`, `snapshot`, `categorize`, `paydates`, `assets`, `cashflow`). Makes **no outbound calls to institutions**.

The UI and all clients call the local API only — never SQLite directly, never the bank.

## Non-negotiable invariants (§14 of spec)

- **Money is integer cents everywhere.** Never floating point. Dollar display uses integer math.
- **Dates are `YYYY-MM-DD` strings.** Period containment is lexicographic.
- **Dedup key is `(accountId, sourceTransactionId)`** with a DB uniqueness constraint. Ingest reconciles, never overwrites: only refresh machine-owned fields; never clobber user-set category, review status, memo, or goal/event links.
- **Sign convention:** positive = money into the account; negative = money out. Holds for both asset and liability accounts. Verify against a real transaction before trusting any report — aggregators often invert this.
- **Transfers and credit-card payments are excluded** from spend totals and the discretionary/surplus calculation (prevents double-counting).
- **A cost is never counted twice:** calendar obligations are de-duped against detected-recurring expenses.
- **The API server binds the LAN, gated by a shared secret** (`API_SHARED_SECRET` in `.env`, checked by `api/middleware/auth.mjs` on every `/api/*` request; the server won't start without it configured). No rate limiting or CORS policy — a private tunnel (Tailscale/SSH) is the stronger option if remote clients beyond the phone snapshot are ever added.
- **The bridge is the only network-touching code.** The API, UI, and any client never call institutions.

## Core planning logic (`core/` — pure functions, no I/O)

All planning logic lives here and is unit-tested against synthetic fixtures with no database or network.

- **`forecast.mjs`** — detects recurring items from ~6 months of history, projects paychecks from biweekly schedule, pulls obligations, builds a day-by-day 90-day timeline, computes the monthly discretionary number (return components, not just the total), flags crunch windows, writes a `forecast_snapshot`.
- **`waterfall.mjs`** — top-down goal allocation: (1) starter buffer → (2) emergency fund → (3) high-APR debts (above ~6–7% APR threshold, decided by `aprBasisPoints`) → (4) sinking/travel/457b in parallel. Computes per-goal ETAs and what-if diffs.
- **`dedup.mjs`** — reconcile logic for ingest; diffs machine-owned fields between an existing row and an incoming one.
- **`rules.mjs`** — first-match-wins rule engine for auto-categorization; user rules at priority 0 (ahead of seeds).
- **`spend.mjs`** — the single defense against double-counting a card purchase + its payment: `SPEND_FILTER_SQL`/`SPEND_FILTER_SQL_T` (raw SQL fragments) and `isSpendEligible()` (in-memory) are the one definition of "exclude transfers and credit-card payments," used by every spend-aggregating query and filter in `api/` and `core/`. `calcSpendCents()` is the in-memory-array convenience wrapper around the same predicate.
- **`merchant.mjs`** — `normalizeMerchant()` strips processor prefixes (`SQ *`/`TST *`/`AMZN*`), trailing entity suffixes, store numbers, and zip/state codes for recurring-detection and display. `normalizeName()` is a looser lowercase-and-strip-punctuation normalization for comparing an obligation's user-typed name against a merchant string (used by `forecast.mjs`'s obligation-suppression and `reconcile.mjs`'s fuzzy matching — kept in sync by living in one place).
- **`reconcile.mjs`** — matches calendar obligations to actual transactions by normalized merchant name + proximity in date, never assigning one transaction to two obligations.
- **`safe-to-spend.mjs`** — the third pipeline stage after forecast → waterfall: deducts the full goal-waterfall allocation from the forecast's discretionary figure to produce the "Safe to Spend" number, at both a monthly and a per-pay-period horizon.
- **`dates.mjs`** — `addDays`/`diffDays` (signed) /`absDiffDays` (unsigned — `reconcile.mjs`'s closest-date sort needs this distinct contract). Shared by every module above instead of each keeping its own copy.

The key test the double-counting fixture must assert: a card purchase followed by its payment counts once (the purchase); the payment is excluded from totals.

`api/services/planning.mjs`'s `getPlanningState()` is the shared entry point that runs forecast → waterfall → Safe to Spend together (short-TTL memoized, invalidated explicitly by goal/debt/obligation mutation routes) — every route that needs any part of the pipeline calls this rather than reimplementing it.

## The ImportBundle contract (§5 of spec)

The bridge's only output — a versioned JSON document the rest of the system depends on. Fields: `bundleVersion`, `generatedAt`, `mode` (`seed`|`incremental`), `accounts[]`, `transactions[]`. **Verify actual OpenBudget MCP field names and sign convention against a real pull** before trusting the mapping.

## SQLite setup

- WAL mode + `busy_timeout` ~5s (bridge/ingest and API share the same file).
- Schema via numbered, ordered, additive migrations in `schema/migrations/` (currently 001–014), each applied inside its own transaction (`schema/migrate.mjs`) so a mid-file failure can't leave partial schema with no record.
- Required: uniqueness index on `transactions(accountId, sourceTransactionId)`; uniqueness index on `accounts(sourceType, sourceAccountId)`.
- `data/finplan.sqlite`, `.env`, `data/backups/`, and real fixtures are gitignored.

## The `.env` file

Gitignored. Keep the project on C: so Windows disk encryption (BitLocker/Device Encryption) covers it. Loaded by `api/env.mjs`, which **must** be the first import in any entry point that needs it — ES module evaluation runs a module's imports, in declaration order, before that module's own top-level code, so an inline loader positioned textually before other imports (the old approach) still runs after them.

Recognized keys:
- `API_SHARED_SECRET` — required for the API to start at all (see the LAN-bind invariant above).
- `LOCAL_LLM_URL` / `LOCAL_LLM_MODEL` — optional, for `api/routes/categorize.mjs`'s local-LLM categorizer (defaults to Ollama on `localhost:11434`, model `llama3.2`).
- `CATEGORIZER_API_KEY` — reserved, currently unused.
- `PORT` — optional, defaults to `3000`.

## Phased build order

Phase 0 (ingest spine) → Phase 1 (visibility/dashboard) → Phase 2 (forecast) → Phase 3 (goals waterfall) → Phase 4 (calendar layer) → Phase 5 (phone snapshot + consistency). Each phase ends shippable. See spec §12 for acceptance checks per phase. All phases are currently built (see Status above); new work is maintenance, fixes, and additions on top rather than initial construction.

## What is explicitly out of scope

Tax-line mapping, invoicing, double-entry bookkeeping, money movement, cloud sync of financial data, multi-user, telemetry, public port exposure, auto-committing calendar cost estimates.
