# bridge/

Phase 0 uses synthetic fixtures only — no real bank connection needed.

The bridge will be implemented in a later phase. Its job:
1. `pull.mjs` — calls the OpenBudget MCP, writes a raw dump
2. `build-bundle.mjs` — normalizes the dump into an `ImportBundle` JSON (`seed` or `incremental` mode)
3. `categorize.mjs` — sends only new/unrecognized merchants to the categorizer model
4. `run-nightly.cmd` — Windows Task Scheduler entry: pull → build → categorize → backup → ingest

**Before implementing:** verify actual OpenBudget MCP field names and sign convention against
a real pull. The sign convention (positive = money in, negative = money out) must be confirmed
against a recognized transaction before trusting any report.
