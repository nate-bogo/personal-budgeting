# Tech Debt

Known technical issues found by code audit — bugs, security gaps, broken tooling, dead code. Separate from `BACKLOG.md`, which is for product ideas. Check items off and move them to `## Fixed` as they're resolved; delete an item outright if it turns out not to apply.

Baseline at time of writing: `npm test` → 53/53 pass. Everything below is in code the tests don't cover.

## P0 — Broken or exposed right now

- [ ] **API binds `0.0.0.0` with no authentication**
  `api/server.mjs:29`
  **Why it matters:** No auth, no CORS policy, no rate limiting on any route. Anyone on the same LAN can read every transaction/balance/account, and can destroy data via `DELETE /api/accounts/:id` (cascades to all its transactions), `/api/goals/:id`, `/api/debts/:id`, `/api/assets/:id`.
  **Fix:** revert `HOST` to `127.0.0.1`; reach the phone snapshot over a Tailscale/SSH tunnel per the spec. If LAN bind is deliberately kept, add shared-secret middleware and update the CLAUDE.md invariant to match reality.

- [ ] **Nightly bridge job is dead — stale hardcoded path**
  `bridge/run-nightly.cmd:4-8`
  **Why it matters:** `cd /d "C:\Users\Nate Bogo\Desktop\Finance Analysis Project"` — that directory no longer exists (project moved under `Desktop\Claude\`). The `cd` fails, `pull.mjs` runs from the wrong cwd and exits non-zero, and since the log path is also relative to the intended cwd, the failure never gets logged. No transactions have been pulled since the move.
  **Fix:** replace with `cd /d "%~dp0.."` (same pattern `launch.cmd:2` already uses correctly). Verify the Task Scheduler "Start in" field too.

- [ ] **`git status` fails — worktree gitlinks committed**
  commit `cdeb94f`
  **Why it matters:** Four `.claude/worktrees/*` directories were committed as gitlinks (mode `160000`). `git status`/`git add -A` now abort with `fatal: not a git repository: .../.git/worktrees/forecasting-system`. Three of the four dirs no longer exist; the fourth (`forecasting-system`) is a stale full copy of the codebase still on disk, silently doubling search results.
  **Fix:** `git rm --cached` the four gitlink entries, add `.claude/worktrees/` to `.gitignore`, `git worktree prune`, delete the stale `forecasting-system` copy on disk.

## P1 — Silent data loss / crashes

- [ ] **PUT routes NULL out fields the client didn't send**
  `api/routes/goals.mjs:33-44`, `api/routes/obligations.mjs:126-135`, `api/routes/assets.mjs:124-149` and `:193-222` (was `:196-211` before the liquid-balance-override field was added)
  **Why it matters:** better-sqlite3 binds `undefined` as SQL NULL without throwing (verified). `goals.mjs` assigns `horizon = ?` and `notes = ?` bare (no `COALESCE`), and the shipped goal-edit UI (`web/index.html:2066-2071`) only sends `name`/`targetCents`/`currentCents`/`monthlyTargetCents`. **Every goal edit wipes that goal's `horizon` and `notes` to NULL.** Same pattern in obligations (`typicalCents`, `linkedGoalId`, `categoryId`) and assets (10+ fields, now including `includeInLiquidBalance` added 2026-08-05 for the Safe to Spend liquid-balance override).
  **Confirmed live 2026-08-05:** reproduced directly on `PUT /api/accounts/:id/metadata` — a request body containing only `{"includeInLiquidBalance":0}` silently wiped that account's `accountSubtype` back to `null` (no `COALESCE` on that field, unlike `isPretax` on the same route which already preserves the existing value when omitted). Not currently reachable through the shipped UI — the asset/liability edit modal always submits every field together — but the endpoint itself has no such guarantee for any other caller.
  **Fix:** use `COALESCE(?, col)` with `?? null` for every optional field on all four routes. `COALESCE` alone isn't quite right for fields the UI needs to let a user explicitly *clear* (e.g. removing an `interestRateBps`) — those need a real "was this key present in `req.body` at all" check (e.g. `'field' in req.body`) rather than a blanket null-coalesce, or `COALESCE` will make clearing a field impossible. Add a regression test asserting a partial PUT preserves untouched columns.

- [ ] **No error-handling middleware — async throw kills the server**
  `api/server.mjs`, `api/routes/categorize.mjs`
  **Why it matters:** Express 4 doesn't catch rejected promises from `async` handlers; Node ≥15 terminates the process on an unhandled rejection. `categorize.mjs` has three async handlers doing DB + `fetch()` work reachable from the Categorize tab.
  **Fix:** add terminal `app.use((err, req, res, next) => …)` error middleware; wrap async handlers or upgrade to Express 5. Add `process.on('unhandledRejection', …)` logging as a backstop.

- [ ] **Nightly backup can silently miss committed data**
  `bridge/run-nightly.cmd:36`
  **Why it matters:** `copy /y data\finplan.sqlite` while the DB is in WAL mode doesn't copy the `-wal`/`-shm` sidecars and issues no checkpoint, so recent commits can be absent from the backup. Backups are also never pruned — unbounded growth in `data/backups/`.
  **Fix:** run `PRAGMA wal_checkpoint(TRUNCATE)` first, or use better-sqlite3's `db.backup()` API instead of a file copy. Add retention/pruning.

- [ ] **Migration destroys user data by name match; seeds fictional debts into every DB**
  `schema/migrations/003_account_nicknames.sql:7`, `schema/migrations/002_settings.sql`
  **Why it matters:** `DELETE FROM obligations WHERE name IN ('Car registration', 'Auto insurance') AND source='manual'` matches on a user-facing name — a real obligation named "Auto insurance" gets destroyed on migrate. Separately, `002_settings.sql` seeds a fake $2,400 paycheck and two fake student loans into every database; they flow straight into the goal waterfall until manually deleted.
  **Fix:** move demo/seed rows into `fixtures/seed.json` (loaded only by `npm run seed`); drop the destructive DELETE from the migration.

- [ ] **Liquid balance silently reads `$0` instead of erroring**
  `api/services/planning.mjs:26-33`
  **Why it matters:** filters `accountSubtype IN ('checking','savings')`; that column was added by migration `009` with no backfill and is only populated by ingest. Any DB migrated but not re-ingested since the move (see nightly-job item above) returns `0` for liquid balance, and Safe to Spend reports a plausible-looking but wrong number instead of surfacing an error.
  **Fix:** backfill `accountSubtype`; have `getLiquidBalanceCents()` distinguish "no classified accounts" from a real zero.

## P2 — Wrong numbers

- [ ] **Income occurrence-counted while expenses are amortized**
  `core/forecast.mjs:173-208`
  **Why it matters:** The code has a detailed comment explaining why recurring *expenses* are amortized per-item (`amount * 30.44 / intervalDays`) instead of occurrence-counted — "horizon-dependent and lumpy." `monthlyIncomeCents` (line 177-178) does exactly that lumpy thing anyway: biweekly pay is 2.167 paychecks/month, but a 90-day window catches 6 or 7 depending on alignment (~±7% swing), propagating into discretionary, the waterfall, and Safe to Spend.
  **Fix:** amortize income the same way (`amountCents * 30.44 / periodDays`), or document why the asymmetry is intentional.

- [ ] **Dashboard "Net" excludes uncategorized spend**
  `api/routes/dashboard.mjs:85`
  **Why it matters:** `discretionaryCents: incomeCents + totalExpenseCents` — both operands come from queries that `JOIN categories`, so uncategorized transactions are excluded. `uncategorizedCents` is computed and shown separately as "+$X unreviewed" but never enters the total, so the headline surplus is overstated by that amount whenever there's a review backlog.
  **Fix:** fold uncategorized outflow into Net, or relabel the figure as "categorized only" in the UI.

- [ ] **Unescaped JSON in a single-quoted HTML attribute breaks on apostrophes**
  `web/index.html:2223` (`esc()` defined at `:3159-3161`)
  **Why it matters:** `data-add-recurring='${JSON.stringify({...})}'` — single-quoted attribute, unescaped JSON, and `esc()` escapes `& < > "` but not `'`. Any merchant name with an apostrophe (`MCDONALD'S`, `TRADER JOE'S`) breaks that row's "+ Oblig." button, and is a stored-XSS vector given P0-1. Lines 1194/1222 do the equivalent correctly with `esc(JSON.stringify(...))` in double quotes — this is the one site that doesn't.
  **Fix:** change line 2223 to `"${esc(JSON.stringify(...))}"`; add `'` → `&#39;` to `esc()`.

- [ ] **Migrations are not atomic; inconsistent `IF NOT EXISTS` usage**
  `schema/migrate.mjs:34-39`, `schema/migrations/011_transaction_indexes.sql`
  **Why it matters:** each migration file runs via `db.exec()` outside a transaction, recorded in `_migrations` only after success. A mid-file failure (e.g. `008_asset_details.sql`'s 10 `ALTER TABLE`s) leaves partial schema with no record, so every re-run then fails on "duplicate column." `011` also lacks `IF NOT EXISTS` unlike its siblings.
  **Fix:** wrap each migration + its `_migrations` insert in one `db.transaction()`; standardize on `IF NOT EXISTS`.

## P3 — Efficiency

- [ ] **Full planning pipeline recomputed on every request**
  `api/services/planning.mjs:88`
  **Why it matters:** a 400-day transaction scan + recurring detection + waterfall + Safe to Spend runs fresh on every call to `/api/dashboard`, `/api/goals`, `/api/goals/whatif`, `/api/snapshot`, and `/api/forecast` — the dashboard alone triggers it alongside ~7 other queries. Fine at current data volume; the 400-day window grows unbounded over time.
  **Fix:** short-TTL memoization keyed on `max(transactions.updatedAt)`.

- [ ] **`/api/reconcile` loads every transaction with no bound**
  `api/routes/obligations.mjs:84-88`, `core/reconcile.mjs:36`
  **Why it matters:** unbounded `SELECT * FROM transactions`, then a nested filter per obligation (O(obligations × transactions)). Obligations only ever match within the same calendar month, so the query should be date-bounded.
  **Fix:** scope the transaction query to the min/max obligation date range.

- [ ] **N+1 queries in the assets route**
  `api/routes/assets.mjs:32-47`
  **Why it matters:** 3 queries per manual asset (history, YTD, YoY) inside a `.map()`. Commit `8173c43` fixed N+1s elsewhere but missed this one.
  **Fix:** batch into 3 total queries using `IN (...)` / window functions.

- [ ] **Prepared statements built inside loops**
  `ingest/ingest.mjs:144`, `api/routes/categorize.mjs:284`
  **Why it matters:** `ingest.mjs` deliberately hoists every other statement above the loop with a comment explaining why ("prepared once, reused across every row") — this one was missed because its SET clause is dynamic.
  **Fix:** small statement cache keyed by column set for the dynamic one; hoist the static one in `categorize.mjs`.

## P4 — Redundancy / vestigial

- [ ] **The documented double-counting guard is dead code** *(most important P4)*
  `core/spend.mjs`
  **Why it matters:** CLAUDE.md calls `calcSpendCents` "the single defense against double-counting a card purchase + its payment." It's imported by nothing but its own test. The real defense — `isTransfer=0 AND isCreditCardPayment=0` — is hand-copied across 17 SQL sites across 5 route files. The passing test proves nothing about production; one omitted clause in a new query reintroduces the exact bug the project is built to prevent.
  **Fix:** route spend aggregation through the shared helper, or define the predicate once (SQL view or exported fragment) and use it everywhere.

- [ ] **Dead schema**
  `allocations` table (`001_init.sql`), `transactions.splitWith` (`007_split_with.sql`), `forecast_snapshots` (written by `api/routes/forecast.mjs:16-19`, never read back)
  **Fix:** drop unused columns/tables, or wire them up if still intended.

- [ ] **`bridge/calendar.mjs` entirely unwired**
  `bridge/calendar.mjs`
  **Why it matters:** all three exports (`pullCalendarEvents`, `detectCostImplication`, `suggestCost`) are imported by nothing; the entry point just throws "not yet configured."
  **Fix:** wire it up per the header's documented setup flow, or delete it and keep the design note in `BACKLOG.md`.

- [ ] **Copy-pasted helpers**
  `addDays()` ×4 (`core/forecast.mjs`, `api/routes/dashboard.mjs`, `api/routes/obligations.mjs`, `schema/seed-pay-dates.mjs`, plus a 5th in `web/index.html`); `diffDays()`/`dayDiff()` ×3 (`core/forecast.mjs`, `core/reconcile.mjs`, `core/safe-to-spend.mjs` — `reconcile.mjs`'s returns an **absolute** value while the others are signed, same name different contract); `normalizeName()` ×2 (`core/forecast.mjs`, `core/reconcile.mjs`, must stay in sync for obligation dedup but nothing enforces it); `esc()`/money formatters duplicated between `web/index.html` and `web/snapshot.html`.
  **Fix:** consolidate into `core/dates.mjs` and a shared `web/util.js`.

- [ ] **`core/money.mjs` barely used**
  `core/money.mjs`
  **Why it matters:** `parseCents` is referenced only by its own test; `formatDollars` only by `snapshot.mjs`. The UI reimplements formatting as `fmtAmt`/`fmtDollarsAbs` and ~20 sites do ad-hoc `(cents/100).toFixed(2)` float math — the exact pattern "integer cents everywhere" exists to discourage, even if tolerable here since it's just display-input prefill.
  **Fix:** low priority; consolidate if touching that code anyway.

- [ ] **Repo hygiene**
  `.claude/settings.local.json` is committed and grants `Read(//c/Users/Nate Bogo/**)` (entire user profile) plus `Bash(git *)` — the `.local.json` suffix means it should be gitignored. `.gitignore` is missing `logs/` and `.claude/worktrees/`. `bridge/README.md` is stale (CLAUDE.md already flags it wrongly describes the bridge as a scaffold).
  **Fix:** gitignore the settings file, add missing gitignore entries, update the README.

- [ ] **Test coverage gaps**
  `core/reconcile.mjs`, `core/merchant.mjs`
  **Why it matters:** `reconcile.mjs` is new, does fuzzy substring matching on user-visible names, and mutates transactions via `POST /api/reconcile` — highest-risk untested module. `merchant.mjs`'s `NOISE_SUFFIX` includes `/\s+[A-Z]{2}$/`, which strips the last two letters off any merchant ending in a two-capital word (e.g. risk of mangling something like `"BEST BUY"` → `"BEST"` depending on match order).
  **Fix:** add unit tests for both.

## Suggested order of work

1. **git status fails** — nothing else can be committed safely until this is fixed.
2. **`0.0.0.0` bind** and **dead nightly job** — close the exposure, restore data flow.
3. **PUT routes NULL fields** — stop the ongoing `horizon`/`notes` erasure, then error middleware, then backup checkpointing.
4. **Apostrophe/esc bug** (one-line, visibly broken), then the income-amortization and dashboard-Net number bugs.
5. **`core/spend.mjs` dead code** — consolidate the double-counting predicate before adding any new query that needs it.
6. Remaining P3/P4 as ordinary cleanup.

## Fixed

*(move items here as they're resolved)*
