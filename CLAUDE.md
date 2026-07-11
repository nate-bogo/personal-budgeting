# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

A local-first personal financial planning tool for one user (Windows 11 host). The full build spec is in `personal-financial-planner-plan.md` — read it before implementing anything. This CLAUDE.md summarizes the non-negotiable constraints and architecture for quick orientation.

## Build commands (reference Node/Express stack)

```bash
npm install
node schema/migrate.mjs          # run migrations + seed categories
npm run seed                     # load synthetic fixtures (no bank needed)
node ingest/ingest.mjs --bundle fixtures/seed.json
npm run api                      # starts API at http://127.0.0.1:PORT
npm test                         # unit tests over core/ (pure, fast)
```

**Real data path** (only after disk encryption is confirmed on):
```bash
node bridge/pull.mjs
node bridge/build-bundle.mjs --mode seed   # first full-history load
# thereafter: run-nightly.cmd via Windows Task Scheduler
```

## Architecture

Three components, all on one Windows 11 host:

- **Bridge** (`bridge/`) — the *only* code that calls financial institutions. Runs nightly via Windows Task Scheduler. Pulls from OpenBudget MCP → normalizes to `ImportBundle` JSON → writes to SQLite via the ingest step.
- **Ingest** (`ingest/`) — CLI-only (not an API endpoint). Reads `ImportBundle` JSON, deduplicates against existing rows, writes to SQLite.
- **API server** (`api/`) — Express, binds to `127.0.0.1` only. Reads/writes SQLite. Serves the web UI and JSON endpoints. Makes **no outbound calls to institutions**.

The UI and all clients call the local API only — never SQLite directly, never the bank.

## Non-negotiable invariants (§14 of spec)

- **Money is integer cents everywhere.** Never floating point. Dollar display uses integer math.
- **Dates are `YYYY-MM-DD` strings.** Period containment is lexicographic.
- **Dedup key is `(accountId, sourceTransactionId)`** with a DB uniqueness constraint. Ingest reconciles, never overwrites: only refresh machine-owned fields; never clobber user-set category, review status, memo, or goal/event links.
- **Sign convention:** positive = money into the account; negative = money out. Holds for both asset and liability accounts. Verify against a real transaction before trusting any report — aggregators often invert this.
- **Transfers and credit-card payments are excluded** from spend totals and the discretionary/surplus calculation (prevents double-counting).
- **A cost is never counted twice:** calendar obligations are de-duped against detected-recurring expenses.
- **The API server never binds to a public port or open LAN** — localhost now, private tunnel (Tailscale/SSH) only when remote clients are added.
- **The bridge is the only network-touching code.** The API, UI, and any client never call institutions.

## Core planning logic (`core/` — pure functions, no I/O)

All planning logic lives here and is unit-tested against synthetic fixtures with no database or network.

- **`forecast.mjs`** — detects recurring items from ~6 months of history, projects paychecks from biweekly schedule, pulls obligations, builds a day-by-day 90-day timeline, computes the monthly discretionary number (return components, not just the total), flags crunch windows, writes a `forecast_snapshot`.
- **`waterfall.mjs`** — top-down goal allocation: (1) starter buffer → (2) emergency fund → (3) high-APR debts (above ~6–7% APR threshold, decided by `aprBasisPoints`) → (4) sinking/travel/457b in parallel. Computes per-goal ETAs and what-if diffs.
- **`dedup.mjs`** — reconcile logic for ingest.
- **`rules.mjs`** — first-match-wins rule engine for auto-categorization; user rules at priority 0 (ahead of seeds).

The key test the double-counting fixture must assert: a card purchase followed by its payment counts once (the purchase); the payment is excluded from totals.

## The ImportBundle contract (§5 of spec)

The bridge's only output — a versioned JSON document the rest of the system depends on. Fields: `bundleVersion`, `generatedAt`, `mode` (`seed`|`incremental`), `accounts[]`, `transactions[]`. **Verify actual OpenBudget MCP field names and sign convention against a real pull** before trusting the mapping.

## SQLite setup

- WAL mode + `busy_timeout` ~5s (bridge/ingest and API share the same file).
- Schema via numbered, ordered, additive migrations in `schema/migrations/`.
- Required: uniqueness index on `transactions(accountId, sourceTransactionId)`; uniqueness index on `accounts(sourceType, sourceAccountId)`.
- `data/finplan.sqlite`, `.env`, `data/backups/`, and real fixtures are gitignored.

## The `.env` file

Contains only `CATEGORIZER_API_KEY`. Gitignored. Keep the project on C: so Windows disk encryption (BitLocker/Device Encryption) covers it.

## Phased build order

Phase 0 (ingest spine) → Phase 1 (visibility/dashboard) → Phase 2 (forecast) → Phase 3 (goals waterfall) → Phase 4 (calendar layer) → Phase 5 (phone snapshot + consistency). Each phase ends shippable. See spec §12 for acceptance checks per phase.

## Code review process

When asked to review code, always delegate to a subagent with **read-only** access (Glob, Grep, Read only — no Edit/Write/Bash). The review must check:

- Security vulnerabilities
- Performance issues
- Adherence to project patterns and this document / the architecture spec (`personal-financial-planner-plan.md`)

Return findings as a prioritized list with file and line references.

## What is explicitly out of scope

Tax-line mapping, invoicing, double-entry bookkeeping, money movement, cloud sync of financial data, multi-user, telemetry, public port exposure, auto-committing calendar cost estimates.
