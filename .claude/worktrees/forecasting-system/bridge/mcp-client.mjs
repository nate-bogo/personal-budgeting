// Shared helper: authenticated MCP HTTP calls + token refresh.

import { readFileSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname   = dirname(fileURLToPath(import.meta.url));
const TOKENS_FILE = join(__dirname, '..', 'data', 'ob-tokens.json');

const MCP_URL        = 'https://api.openbudget.sh/mcp';
const TOKEN_ENDPOINT = 'https://api.openbudget.sh/api/openbudget/auth/mcp/token';

export async function loadTokens() {
  let stored;
  try {
    stored = JSON.parse(readFileSync(TOKENS_FILE, 'utf8'));
  } catch {
    throw new Error('data/ob-tokens.json not found — run: node bridge/auth.mjs');
  }

  if (Date.now() > stored.expiresAt - 60_000) {
    console.log('Token expiring — refreshing…');
    const body = new URLSearchParams({
      grant_type:    'refresh_token',
      client_id:     stored.clientId,
      refresh_token: stored.refreshToken,
    });
    const res = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) throw new Error(`Token refresh failed ${res.status}: ${await res.text()}`);
    const tokens = await res.json();
    stored.accessToken  = tokens.access_token;
    stored.refreshToken = tokens.refresh_token ?? stored.refreshToken;
    stored.expiresAt    = Date.now() + (tokens.expires_in ?? 3600) * 1000;
    writeFileSync(TOKENS_FILE, JSON.stringify(stored, null, 2));
    console.log('✓ Token refreshed');
  }
  return stored;
}

// Initialize an MCP session and return the session ID.
export async function initSession(accessToken) {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: headers(accessToken),
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities:    {},
        clientInfo:      { name: 'finplan-bridge', version: '1.0.0' },
      },
    }),
  });
  if (!res.ok) throw new Error(`MCP init failed ${res.status}: ${await res.text()}`);
  const sessionId = res.headers.get('mcp-session-id') ?? null;
  const data      = parseBody(await res.text());
  if (data.error) throw new Error(`MCP init error: ${JSON.stringify(data.error)}`);
  return sessionId;
}

// Call a named MCP tool and return its parsed JSON result.
export async function mcpCall(toolName, args, accessToken, sessionId) {
  const hdrs = headers(accessToken);
  if (sessionId) hdrs['Mcp-Session-Id'] = sessionId;

  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: hdrs,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }),
  });
  if (!res.ok) throw new Error(`MCP ${toolName} failed ${res.status}: ${await res.text()}`);
  const data = parseBody(await res.text());
  if (data.error) throw new Error(`MCP ${toolName} error: ${JSON.stringify(data.error)}`);
  const text = data.result?.content?.[0]?.text;
  if (text == null) throw new Error(`No content in MCP response for ${toolName}`);
  return JSON.parse(text);
}

function headers(accessToken) {
  return {
    'Content-Type': 'application/json',
    'Accept':       'application/json, text/event-stream',
    'Authorization': `Bearer ${accessToken}`,
  };
}

// Handle both plain JSON and SSE-wrapped responses.
// SSE format: "event: message\ndata: {...}\n\n"
function parseBody(body) {
  const trimmed = body.trim();
  const dataLine = trimmed.split('\n').find(l => l.startsWith('data:'));
  if (dataLine) return JSON.parse(dataLine.slice(5).trim());
  return JSON.parse(trimmed);
}
