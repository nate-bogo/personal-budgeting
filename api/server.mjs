// api/env.mjs must be the first import — see that file for why (ESM evaluates sibling imports
// in declaration order, before this module's own code, so express/router modules that read
// process.env.* at import time need the .env loader to run before they're imported, not just
// textually before them).
import './env.mjs';

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { requireConfiguredSecret, apiAuth } from './middleware/auth.mjs';
import { errorHandler } from './middleware/errors.mjs';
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
// Binds the LAN (not just 127.0.0.1) so the phone snapshot page works over plain wifi without a
// tunnel — see CLAUDE.md. requireConfiguredSecret() below is the tradeoff that makes that safe:
// the server refuses to start unless every /api request will be gated behind a shared secret.
const HOST      = '0.0.0.0';

requireConfiguredSecret();

// Backstop for any rejected promise that somehow still escapes asyncHandler (see
// api/middleware/errors.mjs) — logs instead of letting Node kill the process (default since
// Node 15 for unhandled rejections).
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err);
});

const app = express();
app.use(express.json());

// Static file serving and the /snapshot page shell stay open — they hold no data, everything
// financial is served from /api, which is gated below.
app.use(express.static(join(__dirname, '../web')));
app.get('/snapshot', (_req, res) => {
  res.sendFile(join(__dirname, '../web/snapshot.html'));
});

app.use('/api', apiAuth);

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

// Terminal error handler — must be registered last, after every router.
app.use(errorHandler);

app.listen(PORT, HOST, () => {
  console.log(`API running at http://${HOST}:${PORT}`);
});
