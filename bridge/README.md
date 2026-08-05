# bridge/

The *only* code in this project that talks to financial institutions. The API, UI, and any
client never call institutions — see CLAUDE.md's non-negotiable invariants. Live code, not a
scaffold: it runs nightly via Windows Task Scheduler and is what actually keeps `data/finplan.sqlite`
current.

## Pipeline

1. **`auth.mjs`** — one-time OAuth setup: `node bridge/auth.mjs`. Stores credentials to
   `data/ob-client.json` and `data/ob-tokens.json` (both gitignored).
2. **`mcp-client.mjs`** — shared helper: authenticated MCP HTTP calls to the OpenBudget MCP
   endpoint, with token refresh. Not run directly; imported by `pull.mjs`.
3. **`pull.mjs`** — fetches accounts + transactions from OpenBudget MCP into
   `data/raw-dump.json`.
   ```bash
   node bridge/pull.mjs --mode seed          # full history (first run)
   node bridge/pull.mjs --mode incremental   # since the last pull (nightly)
   ```
4. **`build-bundle.mjs`** — normalizes `data/raw-dump.json` into `data/bundle.json`, an
   `ImportBundle` (see CLAUDE.md §5 of spec for the contract: `bundleVersion`, `generatedAt`,
   `mode`, `accounts[]`, `transactions[]`).
   ```bash
   node bridge/build-bundle.mjs --mode seed
   node bridge/build-bundle.mjs --mode incremental
   ```
5. **`backup.mjs`** — backs up `data/finplan.sqlite` before ingest, using better-sqlite3's
   `db.backup()` (SQLite's online backup API) rather than a plain file copy — safe against a
   live, open database, and doesn't miss commits sitting in the WAL sidecar the way a file copy
   can. Also prunes backups beyond a 30-run retention window. `node bridge/backup.mjs` to run
   standalone.
6. **Ingest** (`ingest/ingest.mjs`, not in this directory) reads `data/bundle.json` and writes to
   SQLite — see the top-level CLAUDE.md.

## Nightly job

`run-nightly.cmd` runs pull → build-bundle → backup → ingest, in that order, logging to
`logs/nightly-YYYYMMDD.log`. Registered via Windows Task Scheduler; see the comment at the top of
that file for the exact Action/Arguments/Start-in fields it expects. Uses `cd /d "%~dp0.."` to
find the project root regardless of where Task Scheduler's own working directory is set to — if
the project ever moves, only the Task Scheduler entry's own Start-in field needs updating, not
this script.

## First real-data load

Only after confirming disk encryption (BitLocker/Device Encryption) is on — see CLAUDE.md's `.env`
section for why.

```bash
node bridge/auth.mjs                       # one-time OAuth
node bridge/pull.mjs --mode seed
node bridge/build-bundle.mjs --mode seed
node ingest/ingest.mjs --bundle data/bundle.json
```

Thereafter, `run-nightly.cmd` via Task Scheduler handles incremental pulls.

**Before trusting any report against real data:** verify the actual OpenBudget MCP field names
and sign convention against a real pull (positive = money in, negative = money out — aggregators
often invert this).

## Not here

A calendar-cost-suggestion feature (Google Calendar → flag upcoming events that likely imply an
out-of-pocket cost) was scaffolded early on as `bridge/calendar.mjs` and later removed as dead
code — none of it was ever wired up. The design note is preserved in the top-level `BACKLOG.md`
under Ideas if it's picked up again.
