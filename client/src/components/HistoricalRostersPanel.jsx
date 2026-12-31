import { useEffect, useState } from 'react';
import PastRosterPicker from './PastRosterPicker';

const base = '/api/admin/seasons';
async function request(path, options) {
  const response = await fetch(base + path, { cache: 'no-store', ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Could not load historical rosters.');
  return data;
}

function reviewNotes({ players, playerIds }) {
  const notes = [];
  if (players[0]?.Games === 1) notes.push('No player has more than one recorded game.');
  if (players[5] && players[4].Games === players[5].Games) notes.push('Players tied for fifth in games played.');
  if (players.some(p => playerIds.includes(p.PlayerId) && p.otherTeams.length)) {
    notes.push('A selected player also appears on another roster this season.');
  }
  return notes;
}

function teamStatus(team) {
  if (team.Source === 'championship') return 'Championship roster';
  if (team.Source === 'corrected') return 'Reviewed';
  return reviewNotes(team).length ? 'Check roster' : 'Estimated';
}

export default function HistoricalRostersPanel() {
  const [seasons, setSeasons] = useState(null);
  const [seasonId, setSeasonId] = useState('');
  const [teams, setTeams] = useState(null);
  const [teamId, setTeamId] = useState('');
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [refresh, setRefresh] = useState(0);
  const team = teams?.find(t => String(t.TeamId) === teamId) || teams?.[0];
  const playerIds = draft ?? team?.playerIds;
  const changed = team && (playerIds.length !== 5 || playerIds.some(id => !team.playerIds.includes(id)));

  function reset() {
    setDraft(null);
    setError('');
    setMessage('');
  }

  useEffect(() => {
    const controller = new AbortController();
    request('/completed', { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setSeasons(data.seasons);
      setSeasonId(current => current || String(data.seasons[0]?.SeasonId ?? ''));
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (!seasonId) return;
    const controller = new AbortController();
    request(`/${seasonId}/historical-rosters`, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setTeams(data.teams);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [seasonId, refresh]);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const data = await request(`/${seasonId}/historical-rosters/${team.TeamId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerIds, revision: team.Revision }),
      });
      setTeams(data.teams);
      setDraft(null);
      setMessage(`Roster saved for ${team.TeamName}.`);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  return <section className="ui-panel past-champions-panel">
    <header><div><h2>Past rosters</h2>
      <p>For seasons without signup rosters, the five players with the most games count toward playoff placements.
        Ties favor the most recent appearance, then the lower player ID.</p></div>
      <button type="button" disabled={busy} onClick={() => {
        reset(); setTeams(null); setRefresh(value => value + 1);
      }}>Refresh</button>
    </header>
    {seasons?.length > 0 && <>
      <label htmlFor="past-roster-season">Season</label>
      <select id="past-roster-season" value={seasonId} disabled={busy} onChange={event => {
        reset(); setTeams(null); setTeamId(''); setSeasonId(event.target.value);
      }}>
        {seasons.map(s => <option key={s.SeasonId} value={s.SeasonId}>{s.LeagueName}</option>)}
      </select>
    </>}
    {!error && (!seasons || (seasonId && !teams)) && <p role="status">Loading rosters…</p>}
    {seasons?.length === 0 && <p>No completed seasons yet.</p>}
    {teams?.length === 0 && <p>No estimates for this season. Seasons with signup rosters use those rosters directly.</p>}
    {team && <>
      <label htmlFor="past-roster-team">Team</label>
      <select id="past-roster-team" value={team.TeamId} disabled={busy} onChange={event => {
        reset(); setTeamId(event.target.value);
      }}>
        {['Check roster','Estimated','Reviewed','Championship roster'].map(status => {
          const group = teams.filter(t => teamStatus(t) === status);
          return group.length > 0 && <optgroup key={status} label={`${status} (${group.length})`}>
            {group.map(t => <option key={t.TeamId} value={t.TeamId}>{t.TeamName} ({t.TeamId})</option>)}
          </optgroup>;
        })}
      </select>
      {team.Source === 'championship' ? <p>This team has a saved championship roster. Edit it under Champions.</p> :
        <form onSubmit={save}>
          <PastRosterPicker key={team.TeamId} title={team.TeamName} players={team.players} playerIds={playerIds}
            disabled={busy} onMove={(id, add) => {
              setDraft(add ? [...playerIds, id] : playerIds.filter(value => value !== id));
              setError(''); setMessage('');
            }}>
            <p className="past-champions-note">{team.Source === 'generated' ? 'Estimated roster' : 'Reviewed roster'} · Remove a selected player to add a replacement.</p>
            {reviewNotes({ ...team, playerIds }).map(note => <p key={note}>{note}</p>)}
          </PastRosterPicker>
          <button className="ui-button-primary" type="submit"
            disabled={busy || playerIds.length !== 5 || (!changed && team.Source === 'corrected')}>
            {busy ? 'Saving…' : changed ? 'Save changes' : 'Confirm roster'}
          </button>
        </form>}
    </>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
