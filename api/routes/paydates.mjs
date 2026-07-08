import { Router } from 'express';
import db from '../db.mjs';

const router = Router();

// GET /api/pay-dates?n=12  — next N upcoming pay dates from today
router.get('/pay-dates', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const n     = Math.min(parseInt(req.query.n ?? '12', 10), 52);
  const rows  = db.prepare(
    `SELECT date, source FROM pay_dates WHERE date > ? ORDER BY date ASC LIMIT ?`
  ).all(today, n);
  res.json({ today, dates: rows.map(r => r.date), rows });
});

// GET /api/pay-dates/year?year=2026  — all pay dates in a given year (for calendar)
router.get('/pay-dates/year', (req, res) => {
  const year = req.query.year ?? new Date().getFullYear();
  const rows = db.prepare(
    `SELECT date, source FROM pay_dates WHERE date LIKE ? ORDER BY date ASC`
  ).all(`${year}-%`);
  res.json({ year, dates: rows.map(r => r.date), rows });
});

export default router;
