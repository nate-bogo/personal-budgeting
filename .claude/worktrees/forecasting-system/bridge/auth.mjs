// One-time OAuth setup. Run once: node bridge/auth.mjs
// Stores credentials to data/ob-client.json and data/ob-tokens.json (both gitignored).

import { randomBytes, createHash } from 'crypto';
import { createServer } from 'http';
import { writeFileSync, existsSync, readFileSync } from 'fs';
import { execSync } from 'child_process';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR  = join(__dirname, '..', 'data');
const CLIENT_FILE = join(DATA_DIR, 'ob-client.json');
const TOKENS_FILE = join(DATA_DIR, 'ob-tokens.json');

const REG_ENDPOINT   = 'https://api.openbudget.sh/api/openbudget/auth/mcp/register';
const AUTH_ENDPOINT  = 'https://api.openbudget.sh/api/openbudget/auth/mcp/authorize';
const TOKEN_ENDPOINT = 'https://api.openbudget.sh/api/openbudget/auth/mcp/token';
const CALLBACK_PORT  = 3473;
const CALLBACK_URL   = `http://localhost:${CALLBACK_PORT}/callback`;
const SCOPES         = 'openid offline_access';

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function pkce() {
  const verifier  = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

async function registerClient() {
  if (existsSync(CLIENT_FILE)) {
    const c = JSON.parse(readFileSync(CLIENT_FILE, 'utf8'));
    console.log(`Using existing client: ${c.client_id}`);
    return c;
  }
  const res = await fetch(REG_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name:               'finplan-bridge',
      redirect_uris:             [CALLBACK_URL],
      grant_types:               ['authorization_code', 'refresh_token'],
      response_types:            ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  if (!res.ok) throw new Error(`Registration failed ${res.status}: ${await res.text()}`);
  const client = await res.json();
  writeFileSync(CLIENT_FILE, JSON.stringify(client, null, 2));
  console.log(`Registered new client: ${client.client_id}`);
  return client;
}

function waitForCallback() {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url   = new URL(req.url, `http://localhost:${CALLBACK_PORT}`);
      const code  = url.searchParams.get('code');
      const error = url.searchParams.get('error');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body style="font-family:sans-serif;padding:2rem"><h2>✓ Authenticated — you can close this tab.</h2></body></html>');
      server.close();
      if (error) reject(new Error(`Auth error: ${error}`));
      else resolve(code);
    });
    server.listen(CALLBACK_PORT, () =>
      console.log(`Waiting for browser callback on port ${CALLBACK_PORT}…`));
    server.on('error', reject);
  });
}

async function exchangeCode(clientId, code, verifier) {
  const body = new URLSearchParams({
    grant_type:    'authorization_code',
    client_id:     clientId,
    code,
    redirect_uri:  CALLBACK_URL,
    code_verifier: verifier,
  });
  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) throw new Error(`Token exchange failed ${res.status}: ${await res.text()}`);
  return res.json();
}

async function main() {
  const client = await registerClient();
  const { verifier, challenge } = pkce();

  const params = new URLSearchParams({
    response_type:         'code',
    client_id:             client.client_id,
    redirect_uri:          CALLBACK_URL,
    scope:                 SCOPES,
    state:                 b64url(randomBytes(16)),
    code_challenge:        challenge,
    code_challenge_method: 'S256',
  });
  const authUrl = `${AUTH_ENDPOINT}?${params}`;
  console.log(`\nOpening browser for authorization…`);
  console.log(`If the browser doesn't open, visit:\n${authUrl}\n`);
  try { execSync(`start "" "${authUrl}"`); } catch { /* browser opened manually */ }

  const code   = await waitForCallback();
  console.log('Got code — exchanging for tokens…');
  const tokens = await exchangeCode(client.client_id, code, verifier);

  writeFileSync(TOKENS_FILE, JSON.stringify({
    clientId:     client.client_id,
    accessToken:  tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt:    Date.now() + (tokens.expires_in ?? 3600) * 1000,
    scope:        tokens.scope,
  }, null, 2));
  console.log('✓ Tokens saved to data/ob-tokens.json');
  console.log('\nNext step: node bridge/pull.mjs --mode seed');
}

main().catch(err => { console.error('Auth failed:', err.message); process.exit(1); });
