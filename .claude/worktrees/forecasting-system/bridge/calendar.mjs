// Phase 4 scaffold: Google Calendar read-only integration.
//
// Setup (one-time):
//   1. Create a Google Cloud project and enable the Calendar API.
//   2. Create OAuth2 credentials (Desktop app), download client_secret.json.
//   3. Run `node bridge/calendar.mjs --auth` to complete the OAuth flow.
//      This writes a refresh token to data/calendar-token.json (gitignored).
//   4. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env.
//
// Once configured, call pullCalendarEvents() from the nightly job (run-nightly.cmd)
// to fetch upcoming events and write cost-implying ones to the obligations table.

export async function pullCalendarEvents({ daysAhead = 90 } = {}) {
  throw new Error(
    'Calendar integration not yet configured. ' +
    'See bridge/calendar.mjs for setup instructions.'
  );
}

// Heuristic: which event titles imply a likely out-of-pocket cost?
export function detectCostImplication(eventSummary) {
  const name = (eventSummary ?? '').toLowerCase();
  const triggers = [
    'flight', 'hotel', 'airbnb', 'concert', 'ticket', 'festival',
    'conference', 'registration', 'trip', 'vacation', 'wedding',
    'dentist', 'doctor', 'vet', 'car service', 'inspection',
  ];
  return triggers.some(kw => name.includes(kw));
}

// Given a calendar event, suggest a cost estimate in cents.
// Real implementation would use ML or a lookup table; this is a placeholder.
export function suggestCost(eventSummary) {
  const name = (eventSummary ?? '').toLowerCase();
  if (name.includes('flight'))     return 45000;  // $450
  if (name.includes('hotel'))      return 20000;  // $200/night
  if (name.includes('concert'))    return 10000;  // $100
  if (name.includes('conference')) return 75000;  // $750
  if (name.includes('dentist'))    return 20000;  // $200
  return null; // can't estimate
}
