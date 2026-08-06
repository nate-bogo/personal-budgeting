# A Personal Financial Planning App — Build Spec (v2)

A single, self-contained spec for a one-user, local-first tool that does what budgeting apps don't: it proves you have free cash flow, forecasts it forward, and routes it toward real goals — while watching your calendar for costs that need adapting to.

This document is written to be handed to a coding agent with no other context. Everything needed to build the system is here. Where it depends on something external the agent can't see (the live OpenBudget MCP field names, the current-year 457b limit, the aggregator's sign convention), that is flagged inline as a "verify at build time" step rather than guessed.

---

## How to read this spec: decision boundaries

This spec separates what is **fixed** from what the **implementer decides**. Respect the split — don't treat reference detail as a mandate, and don't loosen anything marked fixed.

**Fixed (do not change):**
- The architecture in §3 — client–server, the network boundary (only the bridge touches the bank), local-first SQLite as the single source of truth, the API seam, localhost-only / private-tunnel networking.
- The invariants in §14 — the correctness and security rules, including the required **data contract** fields. These are the contract.
- The planning *semantics* — what the forecast must compute and how the waterfall flows (§8) — though **not** the method of computing them.

**The implementer's call (engineer these freely):**
- Language, framework, and libraries (Express, the SQLite driver, etc. shown below are reference choices, not mandates).
- Repo layout and filenames (§4 is illustrative).
- Exact API route names, verbs, and body shapes (§7 is a reference surface).
- Schema column names, types, and any field beyond those §14 marks as contract (§6 is a recommended reference schema).
- Tooling, scripts, test framework, and build commands (§15 is illustrative).
- The algorithms' internal mechanics — data structures, detection heuristics, query strategy — as long as the §8 semantics and §14 invariants hold.

Rule of thumb: the concrete names, routes, columns, and commands below are **reference defaults that keep the spec readable and verifiable** — not requirements. Where §14 marks something as contract, it's fixed; everything else is yours to design, provided the invariants hold.

---

## 1. What you're building, and why

**The user:** one person, ~25, early career, U.S. government job (defined-benefit pension plus a 457b retirement plan), with student loans, building toward an emergency fund, travel, and eventually a family. Paid biweekly.

**The job:** move the user from "tracking what I spent" to "I know I have room, I know what's coming, and I know I'm on track for what matters." In priority order:

1. Make the invisible visible — where the money actually goes (visibility).
2. Establish the one number that matters — consistently free cash flow / discretionary income (the surplus).
3. Forecast that number forward 30/60/90 days, including irregular-but-predictable costs.
4. Route the surplus into an ordered set of goals (the waterfall) and show progress and funding dates.
5. Watch the calendar for high-cost events and check the relevant fund is ready — adapt before, not after.
6. Be usable consistently — automation does the work; the user confirms occasionally.

**The defining constraint (non-negotiable):** the user interface and all client devices make no network calls to financial institutions and hold no account credentials. The only component that touches the bank is an isolated bridge process.

### Non-goals

No tax-line mapping or business accounting. No invoicing or customers. No double-entry bookkeeping. No multi-user accounts. No cloud sync of financial data. No money movement of any kind (read-only toward institutions, always). No precise auto-prediction of event costs — the calendar layer suggests, the user confirms.

---

## 2. Setup prerequisites (do these before any financial data lands)

1. **Encrypt the host disk first.** The SQLite file will hold the user's entire financial history; on an unencrypted drive it is readable as-is. Turn on BitLocker (Pro) or Device Encryption (Home) for the C: drive **before** running the bridge for real, and save the recovery key somewhere outside the machine. *(The user is handling this.)* On Home, Device Encryption only covers C:, so keep the whole project on C:.
2. **Runtime:** Node.js (LTS) on the host. Python optional if the API server is built in FastAPI instead of Express; the spec assumes Node throughout but either works.
3. **Account data feed:** an OpenBudget account (`openbudget.sh`) with the user's banks and cards linked through Plaid (read-only). This is the only paid dependency.
4. **Keep the project folder on C:** so disk encryption covers the store, backups, and the `.env`.

---

## 3. Architecture

A small **client–server** design that lives entirely on one host today, structured so additional client devices (a second desktop, an iPhone) can be added later with no rework.

### The boundary (the core security property)

Exactly one process may reach the network to read financial data: the **bridge**. Everything else — the API server, the web UI, any future phone client — only ever talks to local data through the API. Because the parts the user iterates on can't reach a bank by construction, a bug or bad dependency in the UI cannot exfiltrate financial data or move money.

### Three components, one host

- **The store** — a single local **SQLite** file, the source of truth. File-based, inspectable, accumulating full history. Money is **integer cents** end to end (never floating point). Dates are **`YYYY-MM-DD` strings**.
- **The bridge** — a scheduled **Node** job (run via Windows Task Scheduler on the host), the only network-touching code. It pulls recent activity, normalizes it to a fixed-shape JSON bundle, and a small ingest step writes it to the store.
- **The local API server** — a small **Node** server (Express) that reads and writes SQLite and serves the web UI plus JSON endpoints (§7). It makes **no outbound calls to institutions** — only local file I/O — so the boundary holds.

### The API seam is the future-proofing

The web UI talks to the **local API**, never directly to the SQLite file. That seam is what stops the system from being locked to one machine: a future iPhone app, PWA, or second desktop becomes just another client calling the same endpoints. Build the API once; clients are cheap after.

### The host

The host holds the store, bridge, and API server together (they must be co-located: the bridge/ingest writes the store, the API reads it).

- Use a **personal machine the user controls** — here, a personal **Windows 11** machine. **Do not** put any of this on an employer-managed or work computer.
- Today, clients connect over **localhost only**, no open ports. The API binds to `127.0.0.1`.
- When remote clients are added later, reach the host over a **private tunnel** (Tailscale or SSH) — never a public port, never the open local network.

### Multi-device, deferred

To use the tool from a device other than the host, the host must be **awake and reachable**. Irrelevant today (the user is on the host). When the phone client is added, it's a small choice: use the tool mainly at the host, or keep an always-on home device as host. Nothing to decide now.

### Store concurrency

The bridge/ingest and the API server both touch the same SQLite file. Use **WAL mode** and a **`busy_timeout` of ~5s**; the nightly ingest should exit cleanly rather than fight the API for the write lock.

### Security model (self-contained)

- The UI and all clients make no network calls and hold no secrets — by construction.
- The only secret the bridge holds is the categorizer model key, in a gitignored `.env` (fine on the now-encrypted disk; Windows Credential Manager / DPAPI is optional extra hardening).
- **The highest-value credential is the persisted OpenBudget/Plaid read-session**, which grants read access to every linked account. It is held by the MCP client layer and persisted on disk so the scheduled bridge can reuse it — so disk encryption and the Windows login are part of the security model.
- Read-only access caps the blast radius: a leaked session can read data but cannot move money.
- Link only the accounts you need. The encrypted disk covers backups; if backups are copied elsewhere, encrypt them too.

---

## 4. Repository layout

Illustrative, not prescriptive — name and arrange things however suits the chosen stack. Shown to convey the *shape*: pure logic isolated from I/O, the bridge isolated as the only network-touching code, the store and secrets gitignored.

```
finplan/
  .env                      # gitignored: CATEGORIZER_API_KEY only
  .gitignore                # ignores .env, data/*.sqlite, fixtures/real-*, backups/
  package.json
  data/
    finplan.sqlite          # the store (gitignored)
    backups/                # timestamped copies (gitignored)
  bridge/
    pull.mjs                # OpenBudget MCP pull -> raw dump
    build-bundle.mjs        # raw dump -> ImportBundle JSON (seed | incremental)
    categorize.mjs          # cheap model categorizes only NEW merchants
    run-nightly.cmd         # Task Scheduler entry: pull -> build -> categorize -> backup -> ingest
  ingest/
    ingest.mjs              # ImportBundle JSON -> SQLite (dedup/reconcile)
  core/                     # pure logic, no I/O, unit-tested
    money.mjs               # integer-cents parse/format
    merchant.mjs            # normalizeMerchant()
    rules.mjs               # rule engine (first match wins)
    dedup.mjs               # reconcile contract
    forecast.mjs            # recurring detection + 30/60/90 + discretionary
    waterfall.mjs           # goal allocation + ETAs + what-if
  api/
    server.mjs              # Express, binds 127.0.0.1, reads/writes store
    routes/                 # endpoint handlers (§7)
  web/                      # static SPA the API serves (dashboard, review, goals, forecast)
  fixtures/                 # synthetic ImportBundle JSON + golden datasets for tests
  test/                     # unit tests over core/ (pure, fast)
  schema/
    migrations/             # numbered, ordered SQL migrations
    seed-categories.mjs     # the starter category taxonomy
```

`data/`, `.env`, real fixtures, and backups are gitignored — nothing with real financial data or keys is committed.

---

## 5. The data contract: the ImportBundle

The bridge's only output, and the only thing the rest of the system depends on. A versioned JSON document in a fixed shape. The agent maps the live OpenBudget MCP response fields into this shape — **verify the actual field names and the sign convention against a real pull before trusting it.**

```json
{
  "bundleVersion": 1,
  "generatedAt": "2026-06-25T03:00:00Z",
  "mode": "incremental",
  "accounts": [
    {
      "sourceAccountId": "acct-checking-001",
      "name": "Everyday Checking",
      "institution": "Bank A",
      "accountType": "asset",
      "lastFour": "1234",
      "balanceCents": 250000
    }
  ],
  "transactions": [
    {
      "sourceTransactionId": "txn-abc123",
      "sourceAccountId": "acct-checking-001",
      "postedDate": "2026-06-24",
      "amountCents": -1299,
      "merchant": "BLUE BOTTLE COFFEE",
      "rawDescription": "SQ *BLUE BOTTLE  OAKLAND CA",
      "isPending": false
    }
  ]
}
```

**Sign convention (fix it and verify it):** positive = money into the account (deposits, refunds, a payment posted to a credit card); negative = money out (purchases, withdrawals, charges on a card). Holds for both asset and liability accounts. Aggregators often use the opposite convention — if so, the bridge negates on the way into the bundle. Getting this backwards silently inverts every report, so check it against one real transaction you recognize.

---

## 6. Data model (SQLite)

This is a **recommended reference schema**, not a mandate. Rename, reshape, or restructure it freely — **except** for the fields §14 marks as the required data contract: the `(accountId, sourceTransactionId)` dedup identity, the preserved user-decision fields (category, review status, memo, goal/obligation links), integer-cents amounts, and the obligation→goal link. Those must exist in some form regardless of how the rest is designed; everything else here is illustrative. Build as numbered, ordered, additive migrations. Money is integer cents; dates are `YYYY-MM-DD` strings.

**Ingestion + categorization tables**

- `accounts` — `id`, `name`, `institution`, `accountType` (`asset`|`liability`), `sourceType`, `sourceAccountId`, `lastFour`, `lastKnownBalanceCents`. Unique index `(sourceType, sourceAccountId)`.
- `transactions` — `id`, `accountId`, `sourceTransactionId`, `postedDate`, `amountCents`, `merchant`, `normalizedMerchant`, `rawDescription`, `categoryId`, `reviewStatus` (`needsReview`|`approved`), `suggestedCategoryId`, `suggestionSource` (`rule`|`model`|null), `isPending`, `isTransfer`, `isCreditCardPayment`, `rawImportData` (original JSON, for audit), `createdAt`, `updatedAt`. **Unique index `(accountId, sourceTransactionId)`** — the dedup key.
- `categories` — `id`, `name`, `type` (`income`|`expense`|`transfer`), `isActive`. Seed: housing, utilities, groceries, dining, transport, subscriptions, health, debt-payment, shopping, discretionary, income, transfer.
- `categorization_rules` — `id`, `priority`, `enabled`, `method` (`merchant-exact`|`merchant-contains`|`description`|`amount`|`account`), `matchValue`, `targetCategoryId`, `source` (`user`|`seed`), `matchCount`. User-minted rules get `priority 0` (ahead of seeds).
- `audit_log` — append-only `id`, `entityType`, `entityId`, `action`, `beforeJSON`, `afterJSON`, `createdAt`. Every review decision is audited and undoable.

**Planning tables**

- `goals` — `id`, `name`, `type` (`buffer`|`emergency`|`debt`|`sinking`|`retirement`), `priority`, `targetCents`, `currentCents`, `monthlyTargetCents`, `horizon` (`near`|`mid`|`far`|`ongoing`), `status`, `notes`.
- `debts` — `id`, `name`, `balanceCents`, `aprBasisPoints`, `minPaymentCents`. APR drives waterfall placement (§8b).
- `allocations` — `id`, `month` (`YYYY-MM`), `goalId`, `amountCents`. How the surplus was split, for history and plan-vs-actual.
- `obligations` — `id`, `name`, `date`, `typicalCents`, `linkedGoalId`, `source` (`manual`|`calendar`|`recurring-detected`), `confirmed` (bool).
- `forecast_snapshots` — `id`, `createdAt`, `discretionaryMonthlyCents`, `payloadJSON` (the 30/60/90 timeline), for grading accuracy later.

**Deliberately absent:** no tax-bucket/tax-line columns, no invoice/customer tables, no double-entry ledger.

---

## 7. The local API surface

A **reference** endpoint surface — route names, verbs, and body shapes are the implementer's to design. What's fixed (per §3 and §14): clients reach the store *only* through this local API, and the server binds to `127.0.0.1`. Reads are GET; the few writes are the only path that mutates the store from a client.

**Reads**
- `GET /api/dashboard` → `{ discretionaryMonthlyCents, accountBalances[], counts:{needsReview,...}, topGoal:{name, etaMonths} }`
- `GET /api/transactions?account=&category=&status=&from=&to=` → list
- `GET /api/forecast?days=90` → `{ discretionaryMonthlyCents, timeline[], crunchWindows[] }`
- `GET /api/goals` → goals with computed `etaMonths`
- `GET /api/obligations?withinDays=90` → upcoming events + funding status

**Writes**
- `POST /api/review/:transactionId` → body `{ categoryId, makeRule:boolean, ruleScope:"merchant"|"description" }`; sets category, approves, mints a rule if asked, writes audit.
- `POST /api/review/:transactionId/undo`
- `POST /api/goals`, `PUT /api/goals/:id` → create/edit target, monthly target, priority.
- `POST /api/debts`, `PUT /api/debts/:id`
- `POST /api/obligations` → confirm a suggested event or add one manually.
- `POST /api/forecast/whatif` → body `{ goalId, monthlyTargetCents }`; returns recomputed ETAs without saving.

Ingestion is **not** an API endpoint — it's the CLI step the nightly chain runs, writing the store directly. Keeping ingest off the client surface preserves the boundary.

---

## 8. The planning engine (the heart of the tool)

Pure functions in `core/`, unit-tested with no I/O. This is where the real effort goes — a budgeting app stops at categorized history; this does not.

### 8a. Forecast (`forecast.mjs`)

1. Read the last ~6 months of categorized, approved transactions.
2. **Detect recurring items:** group by `normalizedMerchant`; if charges recur at a regular interval (monthly, biweekly, weekly) with stable amounts, mark as recurring with an expected amount and next date(s). Surface low-confidence ones for a one-time confirm rather than guessing.
3. **Project paychecks** from the configured biweekly schedule (anchor date + amount).
4. **Pull obligations** (manual + calendar + recurring-detected) within the horizon.
5. **Build a day-by-day timeline** for the next 90 days: inflows (paychecks, recurring income) and outflows (recurring expenses, fixed costs, obligations). **Exclude transfers and credit-card payments** from both sides.
6. **Discretionary monthly number** = projected inflows − projected committed outflows, normalized to a month. Return the components so it's auditable, not a black-box figure.
7. **Crunch windows:** flag any rolling 14-day window where outflows exceed inflows plus the starter buffer.
8. Write a `forecast_snapshot`.

### 8b. Goals waterfall (`waterfall.mjs`)

Money flows top-down: the monthly discretionary number fills the highest unfilled level first; the remainder spills down.

| # | Level | Type | Rule |
|---|-------|------|------|
| 1 | Starter buffer | buffer | ~1 month essentials or $1–2k. Built fast, before anything aggressive. |
| 2 | Full emergency fund | emergency | 3–6 months essentials. Lean to 6 if income/rent is lumpy. |
| 3 | High-rate student loans | debt | Debts **above ~6–7% APR** sit here, ahead of goals. The `aprBasisPoints` field decides this automatically: above threshold → placed at level 3; at/below → excluded from the waterfall, minimum payment only, tracked separately. |
| 4 | Travel + family + optional 457b | sinking / far / retirement | Funded in parallel from what's left, by the monthly targets the user sets. |

Algorithm:
1. Get monthly discretionary from the forecast.
2. Order goals by `priority`; place debts by the APR rule above.
3. Allocate top-down: fund level 1 to its target, spill the remainder to level 2, and so on. Ongoing sinking goals (travel) take their `monthlyTargetCents` once higher levels are met.
4. Per goal, **ETA = (targetCents − currentCents) / monthly inflow to that goal**. Ongoing goals report rate, not a finish line.
5. **What-if:** re-run with a modified `monthlyTargetCents` for one goal and return the diff in every downstream ETA. This is how the tool earns "beyond budgeting" — tradeoffs become visible, not abstract.

The order and targets are **user-editable**; the engine only enforces top-down flow and surfaces consequences.

### 8c. Retirement overlay (thin)

- Hold the **pension** as a noted defined-benefit floor — it's why the user's own saving need not dominate the waterfall.
- The **457b** is an optional `retirement` goal. Tag its trait: a governmental 457b has **no early-withdrawal penalty after separation, at any age** (largely locked while still employed), making it flexible and a reasonable long-horizon vehicle. If the plan offers an employer match, model that slice as priority-jumping (free return); if not, it sits in level 4. **Verify the current-year contribution limit at build time** rather than hard-coding a number.

---

## 9. The calendar / high-cost-event layer

The "anticipate and adapt" feature, and the hardest — so design it humble.

- Connect the calendar **read-only**. Detect events implying cost: trips, weddings, holidays, anything matching past patterns.
- **Estimate cost as a suggestion the user confirms**, never an auto-fact ("Trip around July 12 — last similar trip ran ~$900. Set aside that much?"). Store confirmations so estimates improve.
- A confirmed event becomes an `obligation`, which feeds the forecast (§8a) and checks its linked **sinking fund** is on track. Travel here is the *same data* as the travel goal — one mechanism, two views.
- **De-dupe against detected recurring expenses** so a cost isn't counted twice (once as a recurring charge, once as a calendar obligation).
- Nudge **only when adaptation is actually needed** — an event the user is underfunded for. Silence otherwise.

---

## 10. Dashboards & reporting

Shaped around the user's real questions, not a ledger:

- **The surplus, front and center** — this month's discretionary number and its trend.
- **Cash-flow trend** + where the money went (category view).
- **Goal progress** — a bar per waterfall level with its funding ETA.
- **The 30/60/90 forecast** — the upcoming shape, with crunch windows flagged.
- **Upcoming high-cost events** — what's coming and whether the user is funded for it.
- **A phone snapshot** (Phase 5) — surplus, next big event, top goal's ETA. Three seconds, no laptop.

Keep every view answer-shaped: *Do I have room? What's coming? Am I on track?*

---

## 11. Consistency / habit design

Where tools like this die — so design for it explicitly.

- **Automation does the work.** The nightly bridge categorizes; rules handle repeats; the user only confirms genuinely new things. Default state: nothing required.
- **One low-friction touchpoint, tied to payday.** A biweekly 5-minute review when paid: clear the small review queue, glance at the forecast, confirm upcoming-event funding. Anchored to something that already happens.
- **Surface, don't summon.** A passive snapshot (the Phase 5 phone view) beats notifications and guilt. No streaks.
- **Build the boring high-value version first.** The exciting version abandons faster than the dull one that just states the number. Earn complexity only after the simple thing proves it gets used.

---

## 12. Phased milestones (each ends shippable, with an acceptance check)

- **Phase 0 — Ingestion spine.** Bridge + OpenBudget pull + ImportBundle contract + SQLite store + migrations + rules-first/model-rarely categorization + one-card review queue + reconcile-don't-overwrite dedup + the API + a minimal web UI for review.
  *Done when:* a synthetic bundle ingests; a re-ingest is idempotent and preserves a manually-set category; rules auto-categorize repeats; new merchants route to review; the API serves the transaction list; the web UI shows it and a category correction persists and mints a rule.
- **Phase 1 — Visibility.** Dashboard of where money goes + the current discretionary number.
  *Done when:* the dashboard's category breakdown and surplus match a hand-check against the same data. *(Stop here and you already have most of the value.)*
- **Phase 2 — Forecast.** Recurring detection + paychecks + obligations → 30/60/90 view + discretionary projection + crunch flags.
  *Done when:* the timeline renders, recurring items are detected, paychecks project, a crunch window is flagged on a fixture built to contain one, and a `forecast_snapshot` is written.
- **Phase 3 — Goals waterfall.** `goals`/`debts`/`allocations`, top-down allocation, ETAs, what-if; the retirement overlay.
  *Done when:* goals and debts entered, the waterfall allocates top-down, ETAs compute, a what-if shifts downstream ETAs, and a loan above vs. below the APR threshold lands in the right place.
- **Phase 4 — Calendar layer.** Read-only calendar connect + event-cost suggestions + obligations + sinking-fund checks + need-based nudges.
  *Done when:* a trip event produces a cost suggestion; confirming it creates a linked obligation that appears in the forecast and checks the travel fund; it doesn't double-count an already-recurring cost.
- **Phase 5 — Consistency + phone.** Payday touchpoint, quiet-by-default nudges, and the phone snapshot client over a private tunnel.
  *Done when:* the snapshot is reachable from the phone over Tailscale/SSH showing surplus / next event / top-goal ETA, and a need-based nudge fires.

---

## 13. Parameters the user plugs in

The spec encodes the *rules*; these are the *inputs*, held in the store and editable:

- Student loan balances + **APRs** (decide waterfall placement) + minimum payments.
- Take-home income + **biweekly pay dates** (anchor date + amount).
- Emergency-fund target (months of essentials).
- 457b contribution rate, and whether there's an employer match.
- Family-goal horizon (rough; can stay fuzzy — treated as a soft `far`/`mid` bucket).
- Typical cost estimates for recurring high-cost events (travel especially) — self-improving as the user confirms.

---

## 14. Invariants (the rules that must hold, build them in from the start)

**Required data contract** (must exist regardless of how §6 is otherwise named or structured):
- A transaction identity of `(accountId, sourceTransactionId)` with a uniqueness guarantee — the dedup key.
- Persisted user decisions on a transaction that machine processes must never clobber: its category, review status, any memo, and its links to goals/obligations.
- Monetary amounts stored as integer cents.
- A link from an obligation / calendar event to the goal (sinking fund) it draws from, so draws and double-count de-duping work.

**Behavioral and security rules:**
- Money is integer cents end to end. Never floating point. Format to dollars with integer math.
- Dates are `YYYY-MM-DD` strings; period containment is lexicographic comparison.
- The sign convention (§5) is fixed and verified against a real transaction before trusting any report.
- Dedup key is `(accountId, sourceTransactionId)`. Ingestion **reconciles, never overwrites**: refresh only machine-owned fields; preserve the user's category, review status, memo, and goal/event links. A pull carrying no suggestion must never erase one already there.
- Transfers and credit-card payments are excluded from spend totals **and** from the discretionary/surplus calc — the single defense against double-counting (a card purchase counts once when charged; the later payment counts as neither).
- A cost is never counted twice: a calendar obligation is de-duped against any matching detected-recurring expense.
- A sinking-fund draw decrements `currentCents`; the calendar event that triggers it links to the goal.
- The discretionary number is auditable: return its inflow/outflow components, not just the total.
- The API server binds to `127.0.0.1`; it is never exposed to a public port or the open LAN.
- The bridge is the only code that calls institutions; the API, UI, and clients never do.
- Pure logic in `core/` does no I/O, so forecast/waterfall/dedup are unit-tested in microseconds against synthetic fixtures.

---

## 15. Build & verify

Commands below are illustrative (they assume the reference Node layout) — adapt them to the chosen stack. What matters is the *workflow* and the two checks that aren't optional: a development path that runs on synthetic fixtures with no bank, and the double-counting test.

- `npm install`
- `node schema/migrate.mjs` — run migrations, seed categories.
- `npm run seed` — load synthetic ImportBundle fixtures (no bank needed for development).
- `node ingest/ingest.mjs --bundle fixtures/seed.json` — prints `imported=N reconciled=N`.
- `npm run api` — starts the localhost API and serves `web/`. Open `http://127.0.0.1:PORT`.
- `npm test` — unit tests over `core/` (pure, fast). The double-counting fixture (a card purchase followed by its payment) must assert the purchase counts once and the payment is excluded.
- **Real data path (after disk encryption is on):** `node bridge/pull.mjs` then `node bridge/build-bundle.mjs --mode seed` for the first full-history load; thereafter `run-nightly.cmd` via Task Scheduler does pull → build → categorize → backup → ingest. Before scheduling, do one manual end-to-end run and confirm the scheduled (non-interactive) run keeps the OpenBudget session without an auth prompt.

No server deploy, no cloud step. The whole system runs on the host.

---

## 16. What not to build

- No tax-line mapping, invoicing, customers, or double-entry — wrong domain, pure complexity.
- No money movement, ever. Read-only or nothing.
- No cloud sync of financial data, no multi-user, no telemetry.
- Don't expose the API to a public port or the open LAN — localhost now, private tunnel only when remote clients arrive.
- Don't build rich dashboards before Phase 1 proves visibility gets used.
- Don't let the calendar layer auto-commit cost estimates — suggest and confirm, always.
- Don't over-fund the 457b reflexively because "retirement" — the pension covers the floor; weight it against nearer goals deliberately.

---

### The through-line

A budgeting app answers "what did I spend." This tool answers a different question — *do I have room, what's coming, and am I building toward the life I want.* The data layer (ingest, categorize, store) is mechanical; build it quickly and safely. The real effort belongs in the four planning layers — forecast, goals, calendar, consistency — because those are what move the user past expense-tracking, and they are the reason this tool exists.
