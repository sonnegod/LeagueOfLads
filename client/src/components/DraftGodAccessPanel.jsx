import { useEffect, useState } from 'react';

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json' } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not load Draft Lab access');
  return data;
}
const shortDate = value => value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' }) : '';

// Draft Lab access for the active season, one switch per team. Access covers the whole roster
// (finalized roster, or the sign-up roster until then, plus the captain); teams cannot change it.
export default function DraftGodAccessPanel() {
  const [state, setState] = useState(null), [error, setError] = useState(''), [pending, setPending] = useState(''), [search, setSearch] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    request('/api/site-management/draft-lab/teams', { signal: controller.signal })
      .then(data => setState(data)).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, []);
  async function toggle(team) {
    setPending(team.key); setError('');
    try { setState(await request(`/api/site-management/draft-lab/teams/${encodeURIComponent(team.key)}`, { method: 'PUT', body: JSON.stringify({ enabled: !team.provisioned }) })); }
    catch (e) { setError(e.message); } finally { setPending(''); }
  }
  if (!state) return <section className="site-analytics-panel" role={error ? 'alert' : 'status'}>{error || 'Loading Draft Lab access...'}</section>;
  if (!state.season) return <section className="site-analytics-panel"><p>No season is active. Draft Lab access is granted per team in the active season.</p></section>;
  const query = search.trim().toLowerCase();
  const teams = state.teams.filter(t => !query || t.name.toLowerCase().includes(query) || t.players.some(p => p.name.toLowerCase().includes(query)));
  const granted = state.teams.filter(t => t.provisioned).length;
  return <section className="site-analytics-panel draftgod-access">
    <div className="site-analytics-panel-heading">
      <div><h2>Draft Lab access · {state.season.name}</h2>
        <p>{granted} of {state.teams.length} teams have access. It covers each team’s whole roster and captain; teams cannot add or remove anyone. Roster changes apply automatically, and access ends when the season does.</p></div>
      <label className="site-viewers-search">Find a team or player<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Team or player" /></label>
    </div>
    {error && <p role="alert" className="draftgod-access-error">{error}</p>}
    <div className="site-analytics-table-scroll"><table className="site-analytics-table draftgod-access-table">
      <thead><tr><th>Team</th><th>Roster with access</th><th>Plans</th><th>Access</th></tr></thead>
      <tbody>{teams.map(team => <tr key={team.key}>
        <td><strong>{team.name}</strong>{team.captain && <small>Captain {team.captain.name}</small>}</td>
        <td><span className="draftgod-access-roster">{team.players.map(p => p.name).join(', ') || '—'}</span></td>
        <td>{team.plans || '—'}</td>
        <td><button type="button" role="switch" aria-checked={team.provisioned} className={`draftgod-access-switch${team.provisioned ? ' is-on' : ''}`}
          disabled={pending === team.key} aria-label={`Draft Lab access for ${team.name}`} onClick={() => toggle(team)}>
          <span aria-hidden="true" />{team.provisioned ? 'On' : 'Off'}</button>
          {team.provisioned && team.provisionedAt && <small>since {shortDate(team.provisionedAt)}</small>}</td>
      </tr>)}
      {!teams.length && <tr><td colSpan={4} className="site-viewers-empty">{state.teams.length ? 'No team or player matches.' : 'No teams have signed up this season.'}</td></tr>}</tbody>
    </table></div>
    <p className="site-analytics-note">Turning access off keeps the team’s saved plans; turning it back on restores them.</p>
  </section>;
}
