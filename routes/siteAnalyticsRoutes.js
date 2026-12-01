import express from 'express';
import { analyticsEnabled, analyticsPlayer, excludedVisitor, safelyRecord } from '../config/siteAnalytics.js';

export function createSiteAnalyticsRouter({ enabled = analyticsEnabled, excluded = excludedVisitor,
  record = player => safelyRecord(db => db.recordViewer(player)),
  allowedOrigins = ['https://www.leagueoflads.com', 'https://leagueoflads.com',
    ...(process.env.ENVIRONMENT !== 'PROD' ? ['http://localhost:5173', 'http://127.0.0.1:5173'] : [])],
} = {}) {
  const router = express.Router();
  // Only short-lived network rate counters; never persisted or exposed in reports.
  const rates = new Map();
  let cleanedAt = 0;
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/config', (req, res) => res.json({ enabled: enabled() && Boolean(analyticsPlayer(req)) && !excluded(req) }));
  router.delete('/events', (req, res) => {
    res.clearCookie('lads_visitor', { path: '/' });
    return res.status(204).end();
  });
  // Cached older clients may still submit retired traffic/feature events. Ignore them.
  router.post('/events', (req, res) => res.status(204).end());
  router.post('/view', express.json({ limit: '8kb' }), (req, res) => {
    const origin = req.get('origin');
    if (!origin || !allowedOrigins.includes(origin) || req.get('sec-fetch-site') === 'cross-site') {
      return res.status(403).end();
    }
    const player=analyticsPlayer(req);
    if (!enabled() || !player || excluded(req)) return res.status(204).end();
    const now = Date.now();
    if (now - cleanedAt >= 60000) {
      for (const [address, entry] of rates) if (entry.until <= now) rates.delete(address);
      cleanedAt = now;
    }
    const key = req.ip;
    if (!rates.has(key) && rates.size >= 5000) {
      for (const [address, entry] of rates) if (entry.until <= now) rates.delete(address);
      if (rates.size >= 5000) return res.status(429).end();
    }
    let rate = rates.get(key);
    if (!rate || rate.until <= now) { rate = { count: 0, until: now + 60000 }; rates.set(key, rate); }
    if (++rate.count > 120) return res.status(429).end();
    if (!req.body || typeof req.body!=='object' || Array.isArray(req.body) || Object.keys(req.body).length) {
      return res.status(400).json({ error: 'Viewer activity does not accept additional data' });
    }
    record(player);
    return res.status(204).end();
  });
  router.use((error, req, res, next) => {
    if (error.type === 'entity.too.large') return res.status(413).end();
    if (error instanceof SyntaxError) return res.status(400).end();
    return next(error);
  });
  return router;
}
