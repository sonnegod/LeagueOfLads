import { useState } from 'react';
import AsyncSelect from 'react-select/async';
import { ArrowRight, Trash2 } from 'lucide-react';
import { DEFAULT_FORMAT } from '../../../../shared/draftModel.js';
import WorkspaceAccess from './WorkspaceAccess';
import { request, selectStyles, stamp } from './api';

const localTime = iso => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const option = row => ({ value: row.id, label: `${row.name} (${row.id})` });

function LineupEditor({ side, config, setup, onChange, disabled }) {
  const team = setup.teams.find(t => t.key === config[side === 'our' ? 'ourTeam' : 'opponentTeam']);
  const lineup = config.lineups[side], roster = team?.roster.players || [];
  const [extra, setExtra] = useState([]);
  const candidates = [...new Map([...roster, ...extra].map(p => [p.id, p])).values()];
  const setLineup = next => onChange({ ...config, lineups: { ...config.lineups, [side]: next } });
  const nextRole = [1, 2, 3, 4, 5].find(role => !lineup.some(player => player.role === role)) || 0;
  const search = async query => query.trim().length < 2 ? [] : (await request(`/players?search=${encodeURIComponent(query)}`)).players.map(option);
  return <section className="dg-lineup"><h4>{side === 'our' ? 'Our lineup' : 'Their lineup'} <span>{lineup.length}/5</span></h4>
    <p className="dg-muted">{team?.roster.source === 'signup' ? 'From the signup roster: confirm who is playing.' : 'From past appearances: confirm the players and any stand-ins.'}</p>
    {lineup.map((player, index) => {
      const name = candidates.find(p => p.id === player.id)?.name || `Player ${player.id}`;
      return <div key={player.id} className="dg-lineup-row"><strong title={String(player.id)}>{name}</strong>
        <select aria-label={`Position for ${name}`} value={player.role} disabled={disabled} onChange={e => setLineup(lineup.map((p, i) => i === index ? { ...p, role: Number(e.target.value) } : p))}>
          <option value={0}>Flex</option>{[1, 2, 3, 4, 5].map(role => <option key={role} value={role}>Pos {role}</option>)}</select>
        <button type="button" className="dg-icon-button" disabled={disabled} aria-label={`Remove ${name}`} title="Remove" onClick={() => setLineup(lineup.filter(p => p.id !== player.id))}><Trash2 size={14} /></button></div>;
    })}
    {lineup.length < 5 && <div className="dg-lineup-add">
      <select aria-label={`Add to ${side} lineup`} disabled={disabled} value="" onChange={e => { if (e.target.value) setLineup([...lineup, { id: Number(e.target.value), role: nextRole }]); }}>
        <option value="">Add a roster player…</option>{candidates.filter(p => !lineup.some(l => l.id === p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <AsyncSelect aria-label={`Find a stand-in for ${side}`} styles={selectStyles} loadOptions={search} cacheOptions placeholder="Stand-in by name or ID…"
        noOptionsMessage={() => 'Type at least two characters'} isDisabled={disabled} value={null}
        onChange={v => { if (!v || lineup.some(p => p.id === v.value)) return;
          setExtra(current => [...current, { id: v.value, name: v.label.replace(/ \(\d+\)$/, '') }]); setLineup([...lineup, { id: v.value, role: nextRole }]); }} />
    </div>}
  </section>;
}

// Where every session starts: the workspace, its saved plans, and a form for a new matchup.
export default function PlansHome({ setup, config, setConfig, workspaces, workspaceId, canManage, canEdit, drafts, doc, busy, report,
  onWorkspace, onSeason, onTeam, onStart, onOpen, onDelete, onRefreshList, onBack }) {
  const [formatText, setFormatText] = useState(DEFAULT_FORMAT.actions.join(' '));
  const workspace = workspaces.find(w => w.id === workspaceId);
  return <div className="dg-home">
    <section className="dg-card dg-home-plans">
      <header className="dg-card-header"><h3>Match plans</h3>
        <label className="dg-inline-field">Workspace<select aria-label="Team workspace" value={workspaceId} disabled={busy} onChange={e => onWorkspace(Number(e.target.value))}>
          {canManage && <option value={0}>Private archive (owner only)</option>}
          {workspaces.map(w => <option key={w.id} value={w.id}>{w.name}{w.active ? '' : ' · access off'}</option>)}</select></label></header>
      <p className="dg-muted">{workspace ? 'Shared with everyone on the team roster.' : 'Only you can see plans here. Team access is granted in Site Management.'}</p>
      {doc && <button type="button" className="dg-home-current" onClick={onBack}><span><strong>{doc.name}</strong><small>Open now</small></span><ArrowRight size={16} /></button>}
      <div className="dg-saved">{drafts.map(d => <article key={d.id} className={doc?.id === d.id ? 'dg-saved-open' : ''}>
        <button type="button" className="dg-saved-name" disabled={busy} onClick={() => onOpen(d.id)}><strong>{d.name}</strong><small>Updated {stamp(d.updatedAt)}{d.canEdit === false ? ' · view only' : ''}</small></button>
        {d.canEdit !== false && <button type="button" className="dg-icon-button" disabled={busy} aria-label={`Delete ${d.name}`} title="Delete plan"
          onClick={() => { if (window.confirm(`Delete plan “${d.name}”?`)) onDelete(d); }}><Trash2 size={14} /></button>}
      </article>)}</div>
      {!drafts.length && <p className="dg-muted dg-empty">No saved plans yet. Start one on the right.</p>}
      <button type="button" className="dg-link-button" disabled={busy} onClick={onRefreshList}>Refresh list</button>
    </section>

    <section className="dg-card dg-home-new">
      <header className="dg-card-header"><h3>New matchup</h3><span>scouting builds from the league’s drafts and the players’ games</span></header>
      {setup && config ? <form onSubmit={e => { e.preventDefault(); onStart(formatText); }}>
        <div className="dg-fields">
          <label>Season<select disabled={busy || Boolean(workspaceId)} value={setup.seasonId || ''} onChange={e => onSeason(Number(e.target.value))}>
            {setup.seasons.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          {['our', 'opponent'].map(side => <label key={side}>{side === 'our' ? 'Our team' : 'Opponent'}
            <select disabled={busy || (side === 'our' && Boolean(workspaceId))} value={config[side === 'our' ? 'ourTeam' : 'opponentTeam']} onChange={e => onTeam(side, e.target.value)}>
              <option value="">Select team</option>{setup.teams.filter(t => side === 'our' || t.key !== config.ourTeam).map(t => <option key={t.key} value={t.key}>{t.group ? `${t.group} · ` : ''}{t.name}</option>)}</select></label>)}
          <label>Pick order<select value={String(config.firstPick)} disabled={busy} onChange={e => setConfig({ ...config, firstPick: e.target.value === 'true' })}>
            <option value="true">We have first pick</option><option value="false">We have second pick</option></select></label>
        </div>
        <div className="dg-lineups">{['our', 'opponent'].map(side => <LineupEditor key={`${setup.seasonId}:${side}:${config[side === 'our' ? 'ourTeam' : 'opponentTeam']}`}
          side={side} config={config} setup={setup} onChange={setConfig} disabled={busy} />)}</div>
        <details className="dg-advanced"><summary>Advanced</summary>
          <div className="dg-fields">
            <label>Data cutoff<input type="datetime-local" required value={localTime(config.asOf)} onChange={e => { if (e.target.value) setConfig({ ...config, asOf: new Date(e.target.value).toISOString() }); }} /></label>
          </div>
          <label className="dg-rail-field">Draft sequence<textarea rows={2} value={formatText} onChange={e => setFormatText(e.target.value)} /></label>
          <button type="button" className="dg-link-button" onClick={() => setFormatText(DEFAULT_FORMAT.actions.join(' '))}>Restore league order</button>
        </details>
        <button type="submit" className="ui-button-primary" disabled={busy || !canEdit || setup.teams.length < 2 || !config.ourTeam || !config.opponentTeam}>Create match plan</button>
      </form> : !busy && <p className="dg-muted">No seasons available yet.</p>}
    </section>
    {workspace && <WorkspaceAccess workspace={workspace} report={report} />}
  </div>;
}
