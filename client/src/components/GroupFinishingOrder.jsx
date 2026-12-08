import {useEffect, useState} from 'react';
import {ArrowUp, ArrowDown} from 'lucide-react';
import {standingTeamKey, sameStandingRecord} from '../../../shared/groupStandingOrder.js';
import {qualificationStyle} from '../utils/qualificationStyle.js';
import '../styles/qualification.css';

async function request(url, options) {
  const response = await fetch(url, {cache:'no-store', ...options});
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Unable to load finishing order.');
  return data;
}

export default function GroupFinishingOrder({groupId, refreshKey, onResultsUpdated}) {
  const [state, setState] = useState(null), [teams, setTeams] = useState([]);
  const [saving, setSaving] = useState(false), [message, setMessage] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    request(`/api/admin/groupStandingOrder/${groupId}`, {signal:controller.signal})
      .then(data => { if (!controller.signal.aborted) { setState(data); setTeams(data.teams); } })
      .catch(error => { if (!controller.signal.aborted) setMessage(error.message); });
    return () => controller.abort();
  }, [groupId, refreshKey]);

  const canMove = (index, direction) => !saving && !state?.locked && sameStandingRecord(teams[index], teams[index + direction]);
  const move = (index, direction) => {
    if (!canMove(index, direction)) return;
    const next = [...teams];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    setTeams(next);
    setMessage('');
  };
  const changed = teams.some((team, index) => standingTeamKey(team) !== standingTeamKey(state.teams[index]));
  const save = async (clear = false) => {
    setSaving(true); setMessage('');
    try {
      const data = await request('/api/admin/groupStandingOrder', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({leagueId:state.leagueId, groupId:state.groupId, revision:state.revision,
          order:teams.map(standingTeamKey), clear})});
      setState(data); setTeams(data.teams);
      setMessage(clear ? 'Automatic finishing order restored.' : 'Finishing order saved. Team records are unchanged.');
      onResultsUpdated?.();
    } catch (error) { setMessage(error.message); }
    finally { setSaving(false); }
  };
  return <section className="group-finishing-order">
    <h3>Group finishing order</h3>
    <p>Use the arrows to resolve teams tied on wins, losses and Neustadtl. Saved positions determine their slots in the next stage.</p>
    {state?.locked && <p>The group stage has closed. Finishing order is locked.</p>}
    {state?.stale && <p>Records or group membership changed. Review and save a new order if needed.</p>}
    {message && <p role="status" className="admin-teams-message">{message}</p>}
    {state && <>
      <div className="admin-teams-scroll"><table className="admin-teams-table group-finishing-table">
        <thead><tr><th>Pos</th><th>Team</th><th>W–L</th><th>Neustadtl</th><th>Next stage</th><th>Order</th></tr></thead>
        <tbody>{teams.map((team, index) => {
          // Destinations belong to positions, not the team being moved.
          const slot = state.teams[index];
          const destination = slot.Qualification === 'tiebreaker' ? slot.TiebreakerName || 'Tiebreaker'
            : ({upper:'UB', lower:'LB', eliminated:'ELIM'}[slot.Qualification] || '—');
          return <tr key={standingTeamKey(team)}>
            <td className={`finishing-position qualification-${qualificationStyle(slot.Qualification, slot.TiebreakerPool)}`}>{index + 1}</td>
            <th scope="row">{team.TeamName}</th><td>{team.Wins}–{team.Losses}</td><td>{team.Neustadtl ?? team.Score}</td>
            <td>{destination}</td><td><div className="finishing-order-arrows">
              <button type="button" aria-label={`Move ${team.TeamName} up`} disabled={!canMove(index, -1)} onClick={() => move(index, -1)}><ArrowUp size={16} /></button>
              <button type="button" aria-label={`Move ${team.TeamName} down`} disabled={!canMove(index, 1)} onClick={() => move(index, 1)}><ArrowDown size={16} /></button>
            </div></td>
          </tr>;
        })}</tbody>
      </table></div>
      {!state.locked && <div className="finishing-order-actions">
        <button type="button" disabled={!changed || saving} onClick={() => save()}>Save order</button>
        <button type="button" disabled={saving || (!state.applied && !state.stale && !changed)} onClick={() => save(true)}>Use automatic order</button>
      </div>}
    </>}
  </section>;
}
