import { Router } from 'express';
import db from '../db.mjs';
import { getPlanningState } from '../services/planning.mjs';

const router = Router();

router.get('/forecast', (req, res) => {
  const horizonDaysOverride = req.query.days ? parseInt(req.query.days, 10) : undefined;
  const state = getPlanningState({ horizonDaysOverride });
  const { forecast, safeToSpend, waterfall, goalAllocationsCents, dataFreshness } = state;

  // Snapshot is written here only — this is the one route that represents an explicit
  // "run the forecast" action. goals.mjs/snapshot.mjs/dashboard.mjs read the pipeline fresh
  // on every call via getPlanningState() instead of relying on this row, so a stale or
  // never-written snapshot can no longer leave them silently reporting $0.
  db.prepare(`
    INSERT INTO forecast_snapshots (discretionaryMonthlyCents, payloadJSON)
    VALUES (?, ?)
  `).run(forecast.discretionary.monthlyDiscretionaryCents, JSON.stringify({ ...forecast, safeToSpend }));

  res.json({ ...forecast, safeToSpend, waterfall, goalAllocationsCents, dataFreshness });
});

export default router;
