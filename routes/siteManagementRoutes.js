import express from 'express';
import { checkSiteManager } from '../middleware/checkSiteManager.js';
import { analyticsEnabled, getSiteAnalyticsStore } from '../config/siteAnalytics.js';

export function createSiteManagementRouter({ viewerDirectory = () => [],
  report = days => getSiteAnalyticsStore().report(days, analyticsEnabled(), viewerDirectory()),
  bettingRoutes, leagueAnalyticsRoutes, draftWorkspaces = null, onMutation = (req, res, next) => next() } = {}) {
  const router = express.Router();
  router.use(checkSiteManager);
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.use(onMutation);
  if (bettingRoutes) router.use('/betting', bettingRoutes);
  if (leagueAnalyticsRoutes) router.use('/league-analytics', leagueAnalyticsRoutes);

  // Draft Lab access: provisioned per team in the active season; the whole roster gets it.
  if (draftWorkspaces) {
    const draft = fn => (req, res) => {
      try { return res.json(fn(req)); }
      catch (e) {
        if (!e.status) console.error('Draft Lab provisioning:', e);
        return res.status(e.status || 500).json({ error: e.status ? e.message : 'Draft Lab access is unavailable' });
      }
    };
    router.get('/draft-lab/teams', draft(() => draftWorkspaces.provisioning()));
    router.put('/draft-lab/teams/:key', draft(req => draftWorkspaces.provision(req.params.key, req.body?.enabled)));
  }

  router.get('/analytics', (req, res) => {
    const days = req.query.days === undefined ? '7' : req.query.days;
    if (!['1', '7', '30'].includes(days)) {
      return res.status(400).json({ error: 'Choose 1, 7, or 30 days' });
    }
    try { return res.json(report(Number(days))); }
    catch { return res.status(503).json({ error: 'Site analytics is temporarily unavailable' }); }
  });

  return router;
}
export default createSiteManagementRouter();
