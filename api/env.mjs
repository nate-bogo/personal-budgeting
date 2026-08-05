// Loads .env into process.env as a side effect. Must be the FIRST import in any entry point
// that needs it (api/server.mjs) — ES module evaluation always runs a module's imports, in
// declaration order, before that module's own top-level code, so interleaving the load with
// other imports (as this used to be, inline in server.mjs) does not work: every sibling import
// declared after the loader still gets evaluated before the loader's own body runs UNLESS the
// loader is itself a separate module imported first. That was silently breaking
// LOCAL_LLM_URL/LOCAL_LLM_MODEL (api/routes/categorize.mjs) and would have broken
// API_SHARED_SECRET (api/middleware/auth.mjs) the same way: those modules read
// process.env.* at import time, which — via the old inline try/catch positioned textually
// "before" the express/router imports in server.mjs — actually still ran *after* express and
// every router (including categorize.mjs) had already been evaluated.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

try {
  const envPath = join(dirname(fileURLToPath(import.meta.url)), '../.env');
  readFileSync(envPath, 'utf8').split('\n').forEach(line => {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  });
} catch { /* no .env file — that's fine */ }
