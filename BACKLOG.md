# Backlog

Ideas, goals, and long-term items that come up outside the scope of the current task. Not a sprint board — just a durable place to park things so they aren't lost. Move items out (or check them off) once done.

## Open items

## Ideas

- **Calendar-based cost suggestions.** Google Calendar read-only integration for Phase 4: scan
  upcoming events, flag ones that likely imply an out-of-pocket cost (flights, hotels, dentist
  appointments, etc.), and suggest a starting cost estimate so a user doesn't have to remember to
  add every one-off obligation by hand. Never auto-commit the estimate — see CLAUDE.md's
  out-of-scope list ("auto-committing calendar cost estimates").

  Previously scaffolded as `bridge/calendar.mjs` (deleted 2026-08 — all three exports were
  imported by nothing, and the entry point unconditionally threw "not yet configured"). If
  revived, the setup flow that scaffold documented:
  1. Create a Google Cloud project, enable the Calendar API.
  2. Create OAuth2 credentials (Desktop app), download `client_secret.json`.
  3. One-time OAuth flow, writing a refresh token to a gitignored `data/calendar-token.json`.
  4. Add `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` to `.env`.
  5. Call a `pullCalendarEvents()` equivalent from the nightly job (`bridge/run-nightly.cmd`),
     writing cost-implying events to the `obligations` table for user review — not silently.
  A trigger-word heuristic ("flight", "hotel", "dentist", ...) plus a small keyword→cents lookup
  table was the starting point for "does this event imply a cost" and "what might it cost";
  neither was ever validated against real calendar data.

## Done
