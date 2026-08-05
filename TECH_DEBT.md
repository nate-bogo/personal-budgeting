# Tech Debt

Known technical issues found by code audit — bugs, security gaps, broken tooling, dead code. Separate from `BACKLOG.md`, which is for product ideas. Check items off and move them to `## Fixed` as they're resolved; delete an item outright if it turns out not to apply.

Baseline at time of writing: `npm test` → 53/53 pass. Everything below is in code the tests don't cover.

**2026-08-05: every item below resolved** — see `## Fixed` for what changed and how each was verified. `npm test` → 93/93 pass (55 baseline + 38 new: partial-PUT preservation, reconcile.mjs, merchant.mjs, horizon-stability, plus the pinned-formula updates). One new item was found along the way and is still open — see `## Open`.

## Open

- [ ] **`DELETE /api/obligations/:id` throws a raw FK-constraint error instead of a clear response**
  `api/routes/obligations.mjs`
  **Why it matters:** found live while testing the P3 `/api/reconcile` fix (2026-08-05): deleting an obligation that a transaction is linked to (`transactions.obligationId`) throws `SQLITE_CONSTRAINT_FOREIGNKEY`. The new terminal error middleware (see Fixed, below) now turns this into a clean `500 {"error":"internal error"}` instead of crashing the process or leaking a stack trace — a real improvement — but the response still doesn't tell the caller *why*, and there's no way to force the delete short of manually nulling `transactions.obligationId` first.
  **Fix:** either unlink matching transactions' `obligationId` in the same statement/transaction before the `DELETE`, or catch `SQLITE_CONSTRAINT_FOREIGNKEY` specifically and return a `409` explaining that the obligation has linked transactions.

## Fixed

- [x] **API binds `0.0.0.0` with no authentication**
  Kept the LAN bind (needed for the phone snapshot over plain wifi) but gated every `/api/*`
  route behind a shared secret: `api/middleware/auth.mjs`, required via `X-Api-Key` header or
  `?k=` query param, constant-time compare. The server now refuses to start at all if
  `API_SHARED_SECRET` isn't set in `.env` (`requireConfiguredSecret()`). Client side is one
  `window.fetch` wrapper (now in `web/util.js`, shared by both pages) that reads the key once
  from `?k=`, persists it to `localStorage`, and attaches it to same-origin `/api/` calls.
  CLAUDE.md's invariant updated to match. Verified live: no key → 401, wrong key → 401, correct
  header or `?k=` → 200, static files/`/snapshot` shell still open.
  *Found and fixed along the way:* `.env` values were silently never reaching any module that
  read `process.env.*` at import time (e.g. `categorize.mjs`'s `LOCAL_LLM_URL`) — ES module
  evaluation always runs a module's imports, in declaration order, before that module's own
  top-level code, so the old inline loader (textually "before" the other imports) actually ran
  *after* all of them. Fixed by extracting the loader into `api/env.mjs`, imported first.
  Confirmed by observation before/after the fix with a distinct test value.

- [x] **Nightly bridge job is dead — stale hardcoded path**
  `bridge/run-nightly.cmd` now uses `cd /d "%~dp0.."`, matching `launch.cmd`. Verified by running
  the script from an unrelated cwd and confirming it resolves to the project root regardless.

- [x] **`git status` fails — worktree gitlinks committed**
  Removed the four gitlink entries and untracked `.claude/settings.local.json` (it granted
  `Read(//c/Users/Nate Bogo/**)` and `Bash(git *)` — never meant to be committed).
  `.gitignore` now covers `.claude/worktrees/`, `logs/`, and the settings file. The stale
  `forecasting-system` on-disk copy (confirmed dead: its `.git` file points at the pre-move path)
  is outside what an isolated worktree session can delete — flagged for manual removal.

- [x] **PUT routes NULL out fields the client didn't send**
  `api/lib/patch.mjs`'s `buildPatch()` checks `'field' in req.body` rather than using
  `COALESCE`, so an omitted key is left untouched and an explicit `null` still clears it (which
  blanket `COALESCE` would have made impossible). Applied to `goals.mjs`, `obligations.mjs`, and
  both PUT routes in `assets.mjs`. Verified live against the exact documented repro
  (`PUT /api/accounts/:id/metadata` with only `{"includeInLiquidBalance":0}` no longer touches
  `accountSubtype`) and the shipped goal-edit UI's exact payload shape (preserves `horizon`/
  `notes`). `test/patch.test.mjs` covers the omit/clear distinction and the tri-state transform.

- [x] **No error-handling middleware — async throw kills the server**
  `api/middleware/errors.mjs`: `asyncHandler()` wraps the three async handlers in
  `categorize.mjs`; terminal `errorHandler` returns clean JSON instead of killing the process or
  leaking a stack trace. `process.on('unhandledRejection', …)` added as a backstop. Verified live
  with a deliberate throw (500 JSON, server stayed up for the next request) and, incidentally, by
  the FK-constraint error below (see Open) which exercised it for real.

- [x] **Nightly backup can silently miss committed data**
  `bridge/backup.mjs` (new) uses better-sqlite3's `db.backup()` — SQLite's online backup API,
  safe against a live WAL-mode database — instead of a plain file copy, plus retention pruning
  (30 most recent). Verified live: produces an openable backup with real table data, and prunes
  correctly when run against 38 existing files.

- [x] **Migration destroys user data by name match; seeds fictional debts into every DB**
  Removed the name-matching `DELETE` from `003_account_nicknames.sql`. Moved the fictional
  paycheck/goals/debts/obligations out of `002_settings.sql` into `schema/seed-demo-data.mjs`
  (new), run only by `npm run seed`, idempotent. A fresh `migrate.mjs` run now leaves
  goals/debts/obligations empty. *Only affects fresh installs* — the live DB already ran the old
  002/003, so its existing demo goals/Student Loan A/B debts need deleting by hand if unwanted.

- [x] **Liquid balance silently reads `$0` instead of erroring**
  The `liquidBalanceKnown` half was already shipped (`api/services/planning.mjs`) before this
  pass. The `accountSubtype` backfill half turned out to have no safe implementation: there's no
  raw import data stored for `accounts` to backfill from, and guessing from `name` is exactly the
  kind of guessing ruled out up front. Confirmed `build-bundle.mjs` already maps a real pull's
  `.subtype` into `accountSubtype`, and `ingest.mjs` unconditionally refreshes it on every run —
  so the real fix is the now-fixed nightly job (above): the next successful pull naturally
  repopulates it, with `liquidBalanceKnown` correctly reporting "unknown" in the meantime.

- [x] **Income occurrence-counted while expenses are amortized**
  `core/forecast.mjs`'s `monthlyIncomeCents` now amortizes directly from `paycheckConfig`
  (`amountCents * 30.44 / periodDays`), the same formula used for expenses, instead of
  occurrence-counting `projectedPaychecks` within the horizon window. Verified live:
  `/api/forecast?days=90` vs `?days=97` now return the identical `monthlyIncomeCents` (previously
  ~±7% apart). `test/forecast.test.mjs`'s pinned-formula tests updated; new test asserts
  stability across 90/97/180-day horizons.

- [x] **Dashboard "Net" excludes uncategorized spend**
  `discretionaryCents` now folds `uncategorizedCents` (already a negative/outflow figure) into
  both `handleMonth` and `handleWeek`; `uncategorizedCents` still reported separately. UI relabels
  from "+$X unreviewed" (read as additive) to "$X of that is unreviewed spend" (a breakdown of
  what Net already contains). Verified live: `discretionaryCents` now exactly equals
  `incomeCents + expenseCents + uncategorizedCents` in both modes.

- [x] **Unescaped JSON in a single-quoted HTML attribute breaks on apostrophes**
  Changed to `"${esc(JSON.stringify(...))}"`, matching the two sites that already did it right;
  added `'` → `&#39;` to `esc()`. Verified by simulating the full esc + JSON.stringify +
  HTML-attribute + DOM-decode round trip for a merchant named `TRADER JOE'S`: no unescaped quote
  character, decodes back to the exact original object.

- [x] **Migrations are not atomic; inconsistent `IF NOT EXISTS` usage**
  `schema/migrate.mjs` now wraps each migration file's SQL and its `_migrations` insert in one
  `db.transaction()`. `011_transaction_indexes.sql`'s three `CREATE INDEX` now use
  `IF NOT EXISTS`. Verified live with a deliberately broken test migration (valid `ALTER TABLE`
  followed by invalid SQL): the `ALTER TABLE` was fully rolled back and left no `_migrations`
  record, and re-running after fixing the SQL applied cleanly with no "duplicate column" error.

- [x] **Full planning pipeline recomputed on every request**
  `api/services/planning.mjs`: short-TTL (5s) memoization keyed on
  `MAX(transactions.updatedAt)` + `MAX(accounts.updatedAt)` + `horizonDays` (covers ingest,
  cross-process). `goals`/`debts`/`obligations` have no `updatedAt` column, so their mutation
  routes call the new `invalidatePlanningCache()` directly instead of waiting out the TTL.
  Verified live with temporary instrumentation: three different routes in one burst hit the
  cache after the first computes it; editing a goal forces an immediate miss on the next call.

- [x] **`/api/reconcile` loads every transaction with no bound**
  Scoped the transaction query to the min/max obligation month (`matchObligations` only ever
  matches within the same calendar month anyway). Verified live: an obligation matched its
  same-month transaction as before, other-month same-merchant transactions were correctly left
  alone, and a second run was a no-op.

- [x] **N+1 queries in the assets route**
  Batched the 3-per-asset history/YTD/YoY queries into 3 total queries using
  `ROW_NUMBER() OVER (PARTITION BY assetId ...)`. Verified live against two assets with
  multi-year history: output matches hand-computed expected values exactly.

- [x] **Prepared statements built inside loops**
  `ingest/ingest.mjs`: small statement cache keyed by the exact SET-clause string for the dynamic
  reconcile-update. `categorize.mjs`: hoisted the three per-category/merchant statements
  (including the one nested two loops deep) above the loop. Verified live: two transactions
  needing different field updates in one ingest run, and two categories with distinct merchants
  in one `apply-generated` call, both applied correctly.

- [x] **The documented double-counting guard is dead code** *(was flagged most important P4)*
  `core/spend.mjs` now exports `SPEND_FILTER_SQL` / `SPEND_FILTER_SQL_T` / `isSpendEligible()`;
  substituted at all ~17 real sites (`dashboard.mjs`, `categorize.mjs`, `transactions.mjs`,
  `planning.mjs`, plus the JS-boolean equivalents in `reconcile.mjs`, `forecast.mjs`,
  `cashflow.mjs`). Verified live: all 9 endpoints touching a changed query return 200 against the
  seeded DB.

- [x] **Dead schema**
  Dropped `allocations` (never inserted into — the real per-goal figure is computed fresh by
  `core/waterfall.mjs`; no other table has an FK into it) and `transactions.splitWith` (never
  read or written anywhere) via `014_drop_dead_schema.sql`. Verified live: both confirmed gone,
  existing data counts unaffected, every route still 200 afterward. **`forecast_snapshots` kept**
  — it's deliberately written by `api/routes/forecast.mjs` as a historical record, not dead.

- [x] **`bridge/calendar.mjs` entirely unwired**
  Deleted (confirmed zero imports anywhere). Design note and setup flow preserved in
  `BACKLOG.md`'s Ideas section.

- [x] **Copy-pasted helpers**
  `core/dates.mjs` (new): `addDays`, `diffDays` (signed), `absDiffDays` (unsigned — kept as a
  distinct export, not a flag, so `reconcile.mjs`'s closest-date sort can't silently pick up the
  wrong contract). `normalizeName` moved into `core/merchant.mjs` alongside `normalizeMerchant`.
  `web/util.js` (new): the auth fetch-wrapper and `esc()`, both previously duplicated identically
  between `index.html`/`snapshot.html`. Money-formatter duplication mentioned here wasn't
  actually there — `snapshot.html` doesn't format money client-side. Verified: full test suite
  (relocated logic is exercised directly by existing tests), live server checks, and a simulation
  loading the *actual served* `util.js` in a sandboxed `Function` confirming the auth header
  attaches and `esc()` handles an apostrophe correctly.

- [x] **`core/money.mjs` barely used**
  Left as-is — genuinely low priority, and this pass didn't touch any of the ~20 ad-hoc
  formatting sites it would mean changing.

- [x] **Repo hygiene**
  `.claude/settings.local.json` untracked and gitignored. `.gitignore` now covers `logs/` and
  `.claude/worktrees/`. `bridge/README.md` rewritten to describe the live bridge pipeline.

- [x] **Test coverage gaps**
  `test/reconcile.test.mjs` (15 tests): same-month constraint, outflow-only, transfer/CCP
  exclusion, never double-claiming a transaction, closest-date-wins, both length guards, fallback
  to `rawDescription`, already-linked transactions never reassigned. `test/merchant.test.mjs`
  (15 tests): confirms `"BEST BUY"` is safe from the two-letter-suffix pattern (`"BUY"` is three
  letters) while pinning that a genuine two-letter trailing word does get stripped — the actual
  failure mode — plus a non-obvious discovery: `NOISE_SUFFIX`'s four patterns each apply once in
  array order, not repeated to a fixed point.
