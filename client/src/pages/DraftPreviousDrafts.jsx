import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Trophy } from 'lucide-react';

function dateLabel(value) {
  const date = new Date(value?.length === 10 ? `${value}T12:00:00` : value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function DraftPreviousDrafts({ drafts, renderHero }) {
  const [visible, setVisible] = useState(12);
  return <div className="dg-previous-drafts">
    <p className="dg-muted dg-brief-help">Newest first · Games with 3+ selected players, including earlier team IDs. Select or drag any hero into the draft plan. Numbers show overall draft order.</p>
    {!drafts.length && <section className="dg-panel"><p className="dg-muted">No previous drafts recorded for this selected roster before the scouting cutoff.</p></section>}
    {drafts.slice(0, visible).map(draft => <article className="dg-panel dg-history-draft" key={draft.matchId} data-match-id={draft.matchId}>
      <header><div><Link to={`/match/${draft.matchId}`}>Match {draft.matchId}</Link><time>{dateLabel(draft.date)}</time></div>
        <div className="dg-history-badges">
          {!draft.complete && <span className="dg-warning">Incomplete draft{!draft.ordered ? ' · Order unknown' : ''}</span>}
          <span>{draft.rosterPlayers}/5 selected players</span></div></header>
      <div className="dg-history-teams">{[['selected', draft.selectedTeamName, draft.selectedSide], ['opponent', draft.opponentTeamName, draft.selectedSide === 'Radiant' ? 'Dire' : 'Radiant']].map(([side, name, mapSide]) => {
        const won = side === 'selected' ? draft.won : !draft.won;
        const firstPick = draft.firstPick !== null && (side === 'selected' ? draft.firstPick : !draft.firstPick);
        return <section key={side} className={`dg-history-team${won ? ' dg-history-team-winner' : ''}`} aria-label={`${name}${won ? ', winner' : ''}`}>
        <h3><span title={name}>{name}</span><small className={`dg-history-side-${mapSide.toLowerCase()}`}>{mapSide}</small>
          {firstPick && <small>1st Pick</small>}{won && <Trophy size={13} role="img" aria-label="Winner" />}</h3>
        {[true, false].map(isPick => {
          const heroes = draft.actions.filter(action => action.side === side && action.isPick === isPick);
          return <div className={`dg-history-actions${isPick ? ' dg-history-picks' : ' dg-history-bans'}`} key={String(isPick)}>
            <h4>{isPick ? 'Picks' : 'Bans'}</h4><div style={{ '--dg-history-count': Math.max(heroes.length, 1) }}>{heroes.length ? heroes.map(action => renderHero(action)) : <small>None recorded</small>}</div>
          </div>;
        })}
      </section>; })}</div>
    </article>)}
    {visible < drafts.length && <button type="button" className="dg-history-more" onClick={() => setVisible(count => count + 12)}>Show more drafts · {Math.min(visible, drafts.length)} of {drafts.length}</button>}
  </div>;
}
