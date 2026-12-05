import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { Info, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import AnalyticsStatusPanel from '../components/AnalyticsStatusPanel';
import BettingAdminPanel from '../components/BettingAdminPanel';
import BettingTicketsAdmin from '../components/BettingTicketsAdmin';
import DraftGodAccessPanel from '../components/DraftGodAccessPanel';
import SiteViewerActivity from '../components/SiteViewerActivity';
import SiteApiErrorBreakdown from '../components/SiteApiErrorBreakdown';
import './SiteManagement.css';

const formatCount = value => value == null ? '\u2014' : Number(value).toLocaleString('en-US');
function AnalyticsDashboard({ data }) {
  return <div className="site-activity-dashboard">
    <SiteViewerActivity key={data.days} viewers={data.viewers} days={data.days} from={data.period.from} />
      <section className="site-analytics-panel">
        <div className="site-analytics-panel-heading"><div><h2>Site health</h2><p>Reliability and response times</p></div></div>
        <div className="site-analytics-health">
          <div><strong>{data.health.p95ResponseMs === 60000 ? '>30,000' : formatCount(data.health.p95ResponseMs)}{data.health.p95ResponseMs != null && <small>ms</small>}</strong><span>Approximate 95th percentile API time</span></div>
          <div><strong>{data.health.apiErrorPercent}<small>%</small></strong><span>API error rate</span></div>
        </div>
        <ul className="site-analytics-issues">{data.health.issues.map(issue => <li key={issue.name}>
          <span>{issue.name}</span><strong>{formatCount(issue.count)}</strong>
        </li>)}</ul>
        <SiteApiErrorBreakdown data={data.health.errorBreakdown} />
        <p className="site-analytics-note">Across {formatCount(data.health.requests)} API requests, including admin requests and polling. Analytics requests are excluded. Timings use latency buckets; errors include 4xx and 5xx responses.</p>
      </section>
  </div>;
}

export default function SiteManagement() {
  const { user, loading } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs = [['traffic', 'Activity & health'], ['analytics', 'Analytics'], ['betting', 'Betting'], ['tickets', 'Bet tickets'], ['draft-lab', 'Draft Lab access']];
  const activeTab = tabs.some(([key]) => key === params.get('tab')) ? params.get('tab') : 'traffic';
  const [days, setDays] = useState(7);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (loading || !user?.isSiteManager || activeTab !== 'traffic') return undefined;
    const controller = new AbortController();
    fetch(`/api/site-management/analytics?days=${days}`, { signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load site analytics');
        return data;
      })
      .then(data => { if (!controller.signal.aborted) { setResult({ days, data }); setError(null); } })
      .catch(cause => { if (!controller.signal.aborted) setError({ days, message: cause.message }); });
    return () => controller.abort();
  }, [days, loading, user?.isSiteManager, attempt, activeTab]);

  if (loading) return <div className="ui-page">Checking site access...</div>;
  if (!user?.isSiteManager) return <Navigate to="/" replace />;

  const currentError = error?.days === days ? error.message : null;
  const data = result?.days === days ? result.data : null;
  function selectTab(key, focus = false) {
    const next = new URLSearchParams(params); next.set('tab', key); setParams(next);
    if (focus) document.getElementById(`site-management-${key}-tab`)?.focus();
  }
  function navigateTabs(event) {
    const index = tabs.findIndex(([key]) => key === activeTab);
    const key = event.key === 'ArrowRight' ? tabs[(index + 1) % tabs.length][0]
      : event.key === 'ArrowLeft' ? tabs[(index + tabs.length - 1) % tabs.length][0]
      : event.key === 'Home' ? tabs[0][0] : event.key === 'End' ? tabs.at(-1)[0] : null;
    if (key) { event.preventDefault(); selectTab(key, true); }
  }
  return <div className="ui-page site-management-page">
    <header className="site-management-heading">
      <div><div className="site-management-title"><h1>Site Management</h1>
        <span className="site-manager-badge"><ShieldCheck size={14} aria-hidden="true" />Site manager</span></div>
        <p>Viewer activity, API health, league analytics, betting operations, and Draft Lab access.</p></div>
      {activeTab === 'traffic' && <div className="ui-tabs site-analytics-range" role="group" aria-label="Analytics date range">
        <button type="button" className="ui-tab" onClick={() => setAttempt(value => value + 1)}>Refresh</button>
        {[[1, 'Today'], [7, '7 days'], [30, '30 days']].map(([value, label]) =>
          <button key={value} type="button" className="ui-tab" aria-pressed={days === value}
            onClick={() => setDays(value)}>{label}</button>)}
      </div>}
    </header>
    <div className="ui-tabs" role="tablist" aria-label="Site management sections" onKeyDown={navigateTabs}>
      {tabs.map(([key, label]) => <button key={key} type="button" className="ui-tab" role="tab"
        id={`site-management-${key}-tab`} aria-selected={activeTab === key} aria-pressed={activeTab === key}
        aria-controls={`site-management-${key}-panel`} tabIndex={activeTab === key ? 0 : -1}
        onClick={() => selectTab(key)}>{label}</button>)}
    </div>
    <section id={`site-management-${activeTab}-panel`} role="tabpanel" aria-labelledby={`site-management-${activeTab}-tab`}>
    {activeTab === 'analytics' && <AnalyticsStatusPanel />}
    {activeTab === 'betting' && <BettingAdminPanel />}
    {activeTab === 'tickets' && <BettingTicketsAdmin />}
    {activeTab === 'draft-lab' && <DraftGodAccessPanel />}
    {activeTab === 'traffic' && <>
    <div className="site-analytics-preview"><Info size={18} aria-hidden="true" />
      <p>{data ? <><strong>{data.collectionEnabled ? 'Signed-in activity collection enabled.' : 'Collection disabled in this environment.'}</strong>{' '}
        {data.startedAt ? `Data since ${new Date(data.startedAt).toLocaleDateString('en-US', { timeZone: 'America/New_York' })}. ` : 'No activity recorded yet. '}
        Signed-in viewing activity is combined across browsers. Admins, site managers, known bots and opted-out browsers are excluded from viewer tracking. Records are retained for 90 days.</> : 'Loading collection status...'}</p>
    </div>
    {currentError ? <div className="site-analytics-panel" role="alert"><p>{currentError}</p>
      <button type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button>
    </div> : !data ? <div className="site-analytics-panel" role="status">Loading site analytics...</div>
      : <AnalyticsDashboard data={data} />}
    </>}
    </section>
  </div>;
}
