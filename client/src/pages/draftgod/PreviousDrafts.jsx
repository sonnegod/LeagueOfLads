import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Trophy } from 'lucide-react';
import HeroChip from './HeroChip';
import { record, shortDate } from './api';
import { groupSeries } from '../../../../shared/draftSeries.js';

// Earlier drafts of the selected players together (3+), including other team IDs, grouped by series so
// the drafts inside a series read side by side. Newest series first, games in the order played.
export default function PreviousDrafts({ drafts, players, focusHero = null }) {
  const [visible, setVisible] = useState(6), [onlyHero, setOnlyHero] = useState(false);
  const shown = onlyHero && focusHero ? drafts.filter(d => d.actions.some(a => a.heroId === focusHero)) : drafts;
  const series = groupSeries(shown);
  return <div className="dg-history">
    <p className="dg-muted dg-history-help">Games with 3+ of these players this season and last, including earlier team IDs. Numbers show overall draft order. Click a hero for details or to plan it.</p>
    {focusHero && <label className="dg-history-filter"><input type="checkbox" checked={onlyHero} onChange={e => setOnlyHero(e.target.checked)} />Only drafts with the hero open in details</label>}
    {!shown.length && <section className="dg-card"><p className="dg-muted">No previous drafts recorded for this roster before the scouting cutoff.</p></section>}
    {series.slice(0, visible).map(group => {
      const last = group.games.at(-1), wins = group.games.filter(d => d.won).length;
      return <section className="dg-series" key={group.key} aria-label={`Series against ${last.opponentTeamName}`}>
        <header className="dg-series-header">
          <h3>vs {last.opponentTeamName}</h3>
          {last.previousSeason && <span className="dg-series-season">Last season</span>}
          <span className={`dg-series-result ${wins * 2 > group.games.length ? 'dg-result-win' : wins * 2 < group.games.length ? 'dg-result-loss' : ''}`}>{record(wins, group.games.length)}</span>
          <span className="dg-muted">{shortDate(group.games[0].date)} · {group.games.length} {group.games.length === 1 ? 'game' : 'games'}{group.stage ? ` · ${group.stage}` : ''}</span>
        </header>
        <div className="dg-history-grid">{group.games.map((draft, index) => <article className="dg-card dg-history-draft" key={draft.matchId} data-match-id={draft.matchId}>
      <header><div><strong className="dg-history-game">Game {index + 1}</strong><Link to={`/match/${draft.matchId}`}>Match {draft.matchId}</Link><time>{shortDate(draft.date)}</time></div>
        <div className="dg-history-badges">
          {!draft.complete && <span className="dg-warning">Incomplete draft{!draft.ordered ? ' · Order unknown' : ''}</span>}
          <span>{draft.rosterPlayers}/5 selected players</span></div></header>
      <div className="dg-history-teams">{[['selected', draft.selectedTeamName, draft.selectedSide], ['opponent', draft.opponentTeamName, draft.selectedSide === 'Radiant' ? 'Dire' : 'Radiant']].map(([side, name, mapSide]) => {
        const won = side === 'selected' ? draft.won : !draft.won;
        const firstPick = draft.firstPick !== null && (side === 'selected' ? draft.firstPick : !draft.firstPick);
        return <section key={side} className={`dg-history-team${won ? ' dg-history-team-winner' : ''}`} aria-label={`${name}${won ? ', winner' : ''}`}>
          <h3><span title={name}>{name}</span><small className={`dg-history-side-${mapSide.toLowerCase()}`}>{mapSide}</small>
            {firstPick && <small>1st pick</small>}{won && <Trophy size={13} role="img" aria-label="Winner" />}</h3>
          {[true, false].map(isPick => {
            const heroes = draft.actions.filter(action => action.side === side && action.isPick === isPick);
            return <div className={`dg-history-actions${isPick ? ' dg-history-picks' : ' dg-history-bans'}`} key={String(isPick)}>
              <h4 className="sr-only">{isPick ? 'Picks' : 'Bans'}</h4>
              <div style={{ '--dg-history-count': Math.max(heroes.length, 1) }}>{heroes.length ? heroes.map(action => <HeroChip key={`${action.heroId}:${action.order}`}
                heroId={action.heroId} playerId={action.playerId} variant="tile" label={String(action.order ?? '?')}
                caption={[players[action.playerId]?.name, action.phase ? `Phase ${action.phase}` : '', isPick ? 'Pick' : 'Ban'].filter(Boolean).join(' · ')}
                className={focusHero === action.heroId ? 'dg-chip-focus' : ''} />) : <small>None recorded</small>}</div>
            </div>;
          })}
        </section>;
      })}</div>
    </article>)}</div>
      </section>;
    })}
    {visible < series.length && <button type="button" className="dg-more" onClick={() => setVisible(count => count + 6)}>Show more series · {Math.min(visible, series.length)} of {series.length}</button>}
  </div>;
}
