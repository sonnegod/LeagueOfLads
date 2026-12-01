import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { SiteAnalyticsStore } from './siteAnalyticsStore.js';
import { isSiteManagerSteamId } from '../middleware/checkSiteManager.js';
import {apiErrorContext} from './apiErrorDetails.js';

export const analyticsEnabled = () => process.env.SITE_ANALYTICS_ENABLED === 'true'
  || (process.env.SITE_ANALYTICS_ENABLED !== 'false' && process.env.ENVIRONMENT === 'PROD');
let store;
let lastFailure = 0;
const siteAnalyticsPath=fileURLToPath(new URL('../db/SiteAnalytics.db', import.meta.url));
export const getSiteAnalyticsStore = () => store ??= new SiteAnalyticsStore(
  siteAnalyticsPath);
export function safelyRecord(action) {
  try { action(getSiteAnalyticsStore()); } catch (error) {
    if (Date.now() - lastFailure > 60000) {
      console.error('Site analytics unavailable:', error.message);
      lastFailure = Date.now();
    }
  }
}
export const trackingDeclined = req => req.get('DNT') === '1' || req.get('Sec-GPC') === '1';
export const analyticsPlayer = req => req.isAuthenticated?.() && /^\d{17}$/.test(req.user?.id || '')
  ? String(req.user.id) : null;
export function analyticsPlayerDirectory(league) {
  return league.prepare(`SELECT CAST(l.SteamID AS TEXT) playerId,
    COALESCE(NULLIF(TRIM(CAST(p.PlayerName AS TEXT)),''),NULLIF(TRIM(CAST(l.Username AS TEXT)),''),'Player '||l.SteamID) name
    FROM Logins l LEFT JOIN PlayerInfo p ON p.PlayerId=l.SteamID WHERE l.SteamID>0 AND l.SteamID<4294967295`).all();
}
export function initializeSiteAnalytics(league,{enabled=analyticsEnabled,exists=()=>existsSync(siteAnalyticsPath),record=safelyRecord}={}) {
  if(!enabled()&&!exists())return;
  record(analytics=>{
    const result=analytics.removeAnonymousHistory(analyticsPlayerDirectory(league));
    if(result.removed)console.log(`Removed ${result.removed} anonymous site-analytics history rows.`);
  });
}
export const excludedVisitor = req => trackingDeclined(req)
  || isSiteManagerSteamId(req.user?.id)
  || /bot|spider|crawler|headless|preview|lighthouse/i.test(req.get('user-agent') || '');
// Aggregate every API response, including parser failures; no per-request records are retained.
export function createSiteApiHealth({ enabled = analyticsEnabled,
  record = (status, duration, details) => safelyRecord(db => db.recordApi(status, duration, details)),
} = {}) {
  return (req, res, next) => {
    if (!enabled() || !req.path.startsWith('/api/')
      || /^\/api\/(site-analytics|site-management)(\/|$)/.test(req.path)
      || /^\/api\/(liveMatches\/stream|match-results\/stream|inhouses\/(stream|activity\/stream))\/?$/.test(req.path)) return next();
    const start = performance.now();
    res.once('finish', () => record(res.statusCode, performance.now() - start,
      res.statusCode>=400?apiErrorContext(req):undefined));
    next();
  };
}
export const siteApiHealth = createSiteApiHealth();
process.once('exit', () => { if (store) { try { store.close(); } catch { /* Process is exiting. */ } } });
