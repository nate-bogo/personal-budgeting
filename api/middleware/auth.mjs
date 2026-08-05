// Shared-secret gate for /api — the API binds the LAN (see CLAUDE.md invariants), so every
// request must present API_SHARED_SECRET or be rejected. This is deliberately not full
// auth (no sessions, no users — there's exactly one user) and not a substitute for a tunnel;
// it exists so a device on the same wifi can't read balances/transactions or issue destructive
// DELETEs without the secret from the .env file this machine's owner controls.
//
// Accepted as either:
//   - header  X-Api-Key: <secret>
//   - query   ?k=<secret>   (so the phone snapshot URL can be a plain bookmark)
import { timingSafeEqual } from 'node:crypto';

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ''));
  const bufB = Buffer.from(String(b ?? ''));
  // timingSafeEqual throws on length mismatch — compare against a same-length buffer first so
  // the length check itself isn't a timing side channel worth caring about here, then bail out.
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// Called once at server startup, not per-request. Fails closed: no secret configured means the
// server refuses to start bound to a LAN-reachable host, rather than silently serving unguarded.
export function requireConfiguredSecret() {
  const secret = process.env.API_SHARED_SECRET;
  if (!secret || !secret.trim()) {
    throw new Error(
      'API_SHARED_SECRET is not set in .env. The API binds the LAN and refuses to start ' +
      'without a shared secret configured — see CLAUDE.md. Add a line like:\n' +
      '  API_SHARED_SECRET=<a long random string>\n' +
      'to .env, then restart.'
    );
  }
  return secret;
}

export function apiAuth(req, res, next) {
  const secret = process.env.API_SHARED_SECRET;
  const supplied = req.get('X-Api-Key') ?? req.query.k;
  if (safeEqual(supplied, secret)) return next();
  res.status(401).json({ error: 'unauthorized' });
}
