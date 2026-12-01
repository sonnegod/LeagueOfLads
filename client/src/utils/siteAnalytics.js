let excluded = true;
let configuration;

export function analyticsOptedOut() {
  try { return localStorage.getItem('lads.analytics.optOut') === '1'; } catch { return true; }
}
const declined = () => analyticsOptedOut() || navigator.doNotTrack === '1'
  || window.doNotTrack === '1' || navigator.globalPrivacyControl === true;

export function setAnalyticsOptOut(value) {
  try { localStorage.setItem('lads.analytics.optOut', value ? '1' : '0'); } catch { return; }
  if (value) fetch('/api/site-analytics/events', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
  window.dispatchEvent(new Event('lads-analytics-preference'));
}

export async function configureSiteAnalytics(isExcluded, playerId) {
  excluded = isExcluded;
  if (excluded || !playerId || declined()) return false;
  if (configuration?.playerId !== playerId) {
    configuration = { playerId, allowed: fetch('/api/site-analytics/config', { credentials: 'same-origin' })
      .then(response => response.ok ? response.json() : { enabled: false })
      .then(data => data.enabled === true).catch(() => false) };
  }
  const current = configuration;
  const allowed = await current.allowed;
  return allowed && configuration === current && !excluded && !declined();
}

export function trackViewerActivity() {
  if (excluded || declined()) return;
  // The server derives identity from the authenticated session. Send no URLs,
  // page categories, referral sources, feature events or account identifiers.
  fetch('/api/site-analytics/view', { method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: '{}', keepalive: true }).catch(() => {});
}

export const isViewerPage = pathname => !/^\/(admin|site-management|dashboard|privacy-policy)(\/|$)/.test(pathname);
