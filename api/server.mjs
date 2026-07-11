import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Load .env before anything else reads process.env
try {
  const envPath = join(dirname(fileURLToPath(import.meta.url)), '../.env');
  readFileSync(envPath, 'utf8').split('\n').forEach(line => {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  });
} catch { /* no .env file — that's fine */ }

import express from 'express';
import transactionsRouter from './routes/transactions.mjs';
import reviewRouter       from './routes/review.mjs';
import dashboardRouter    from './routes/dashboard.mjs';
import forecastRouter     from './routes/forecast.mjs';
import goalsRouter        from './routes/goals.mjs';
import obligationsRouter  from './routes/obligations.mjs';
import snapshotRouter     from './routes/snapshot.mjs';
import categorizeRouter   from './routes/categorize.mjs';
import payDatesRouter     from './routes/paydates.mjs';
import assetsRouter       from './routes/assets.mjs';
import cashflowRouter     from './routes/cashflow.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT      = parseInt(process.env.PORT ?? '3000', 10);
// Localhost only — never bind to a public port or open LAN interface (see CLAUDE.md §14).
// Remote/phone access should go through a private tunnel (Tailscale/SSH), not a wider bind.
const HOST      = '127.0.0.1';

const app = express();
app.use(express.json());
app.use(express.static(join(__dirname, '../web')));

// Clean URL for the phone snapshot page (Phase 5)
app.get('/snapshot', (_req, res) => {
  res.sendFile(join(__dirname, '../web/snapshot.html'));
});

app.use('/api', transactionsRouter);
app.use('/api', reviewRouter);
app.use('/api', dashboardRouter);
app.use('/api', forecastRouter);
app.use('/api', goalsRouter);
app.use('/api', obligationsRouter);
app.use('/api', snapshotRouter);
app.use('/api', categorizeRouter);
app.use('/api', payDatesRouter);
app.use('/api', assetsRouter);
app.use('/api', cashflowRouter);

app.listen(PORT, HOST, () => {
  console.log(`API running at http://${HOST}:${PORT}`);
});
