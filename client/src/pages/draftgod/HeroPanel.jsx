import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import HeroDisplay from '../../components/HeroDisplay';
import { DRAFT_PLAN_SECTIONS, draftTargetSection } from '../../../../shared/draftPlan.js';
import { useWorkspace } from './workspace';
import { heroCaption, heroSummary, leagueScope, SIDES, teamOf } from './scouting';
import { frac, record, shortDate } from './api';

// Everything known about one hero for this matchup: who plays it, how each roster drafts it,
// what the league does with it, and the drafts it appeared in.
export default function HeroPanel({ heroId, onClose, onPlan }) {
  const { data, config, names, plan, canEdit, busy } = useWorkspace();
  const panel = useRef(null);
  useEffect(() => {
    panel.current?.focus();
    const escape = event => { if (event.key === 'Escape' && !document.querySelector('.dg-menu')) onClose(); };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [heroId, onClose]);
  const summary = heroSummary(data, config, heroId), planned = plan.targets.find(t => t.heroId === heroId);
  const teamName = side => teamOf(data, config, side).name;
  return <aside className="dg-hero-panel" aria-label={`${names.get(heroId)} details`} ref={panel} tabIndex={-1}>
    <header><HeroDisplay heroId={heroId} heroName={names.get(heroId)} iconSize={36} link={false} />
      <Link to={`/hero/${heroId}`} className="dg-hero-link">Hero page ↗</Link>
      <button type="button" className="dg-icon-button" aria-label="Close hero details" onClick={onClose}><X size={16} /></button></header>
    {planned && <p className="dg-hero-planned">In plan · {DRAFT_PLAN_SECTIONS[draftTargetSection(planned)]}</p>}
    {canEdit && <div className="dg-hero-plan" role="group" aria-label="Add to plan">{Object.entries(DRAFT_PLAN_SECTIONS).map(([section, label]) =>
      <button key={section} type="button" disabled={busy} aria-pressed={planned && draftTargetSection(planned) === section} onClick={() => onPlan(heroId, section)}>
        <span className={`dg-section-dot dg-section-${section.split('-')[0]}`} />{label.replace('Picks · ', 'Pick ').replace('Bans · ', 'Ban ')}</button>)}</div>}

    <section><h3>Who plays it</h3>{summary.players.map(({ side, rows }) => <div key={side} className="dg-hero-side">
      <h4>{teamName(side)}</h4>
      {rows.map(({ slot, row }) => <p key={slot.id}><strong>{data.players[slot.id]?.name}</strong><span>{slot.role ? `Pos ${slot.role} · ` : ''}{heroCaption(row, data.league)}{row.pubs180 > row.pubs ? ` · ${row.pubs180} pubs in 180 days` : ''}</span></p>)}
      {!rows.length && <p className="dg-muted">No league games or recent pubs on it.</p>}
    </div>)}</section>

    <section><h3>How each roster drafts it</h3>{summary.rosters.map(r => {
      const pickWins = r.picks.filter(h => h.draft.won).length;
      return <div key={r.side} className="dg-hero-stat"><strong>{teamName(r.side)}</strong>
        {r.drafts ? <>
          <span>Picked {frac(r.picks.length, r.drafts)}{r.picks.length ? ` · ${record(pickWins, r.picks.length)} when picked` : ''}</span>
          <span>Banned by them {frac(r.bans.length, r.drafts)} · Banned against them {frac(r.bannedAgainst.length, r.drafts)}</span>
          <span>Total picked or banned against {frac(r.picks.length + r.bannedAgainst.length, r.drafts)}</span>
        </> : <span>No roster drafts on record</span>}
      </div>;
    })}</section>

    {summary.league && <section><h3>League</h3><p className="dg-hero-stat"><strong>{leagueScope(data.league)}</strong>
      <span>Picked {frac(summary.league.picks, summary.league.drafts)} · Banned {frac(summary.league.bans, summary.league.drafts)}</span></p></section>}

    <section><h3>Recent drafts with it</h3>
      {summary.recent.map(({ draft, action, side }) => {
        // The result for whichever team picked or banned it.
        const won = action.side === 'selected' ? draft.won : !draft.won;
        return <p key={draft.matchId} className="dg-hero-draft">
          <span className="dg-hero-draft-head"><span className={`dg-result ${won ? 'dg-result-win' : 'dg-result-loss'}`} title={won ? 'Won' : 'Lost'}>{won ? 'W' : 'L'}</span>
            <Link to={`/match/${draft.matchId}`}>{shortDate(draft.date)}</Link></span>
          <span>{action.side === 'selected' ? draft.selectedTeamName : draft.opponentTeamName} {action.isPick ? 'picked' : 'banned'} · {won ? 'won' : 'lost'}{action.order ? ` · action ${action.order}` : ''}{action.phase ? ` · phase ${action.phase}` : ''}
            {action.isPick && data.players[action.playerId] ? ` · ${data.players[action.playerId].name}` : ''}{action.side === 'selected' ? '' : ` · vs ${teamName(side)}`}</span></p>;
      })}
      {!summary.recent.length && <p className="dg-muted">Not in any recorded draft of either roster.</p>}
    </section>
    <small className="dg-footnote">Counts from league drafts before {shortDate(data.asOf)} and pubs over the last 30 days. {SIDES.length} rosters, players followed across team IDs.</small>
  </aside>;
}
