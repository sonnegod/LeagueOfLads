import HeroChip from './HeroChip';
import { useWorkspace } from './workspace';
import { assignPicks, heroCaption, pickTiming, playerHeroes, SIDES, teamOf, TIMING_LABELS } from './scouting';

// Late picks come down to the comfort of whoever has not picked yet. For each side: who is left,
// and which of their heroes are still available. picks: { our: [{ heroId, playerId }], opponent: [...] }.
export default function WhoIsLeft({ picks, used, action = null }) {
  const { data, config, names } = useWorkspace();
  return <section className="dg-card dg-left" aria-label="Who is left to pick">
    <header className="dg-card-header"><h3>Who’s left</h3><span>remaining players and their available heroes</span></header>
    <div className="dg-left-sides">{SIDES.map(side => {
      const lineup = config.lineups[side], { assigned, remaining } = assignPicks(data, lineup, picks[side] || []);
      const phases = data.teamDraftProfiles?.[side]?.positionPhases;
      const role = action && (action.type === 'pick' ? action.side === side ? 'next-pick' : '' : action.side !== side ? 'ban-target' : '');
      return <div key={side} className={`dg-left-side dg-left-${side}${role ? ` dg-left-${role}` : ''}`}>
        <h4><span>{teamOf(data, config, side).name}</span><small>{role === 'next-pick' ? 'Picking next · ' : role === 'ban-target' ? 'Ban candidates · ' : ''}{remaining.length} of 5 left</small></h4>
        {remaining.map(slot => {
          const timing = pickTiming(phases, slot.role);
          const heroes = playerHeroes(data, slot.id).filter(r => !used.has(r.heroId) && (r.confirmed || r.season || r.league >= 2 || r.pubs >= 2)).slice(0, 6);
          return <div className="dg-left-player" key={slot.id}>
            <p><span className="dg-pos">{slot.role ? `Pos ${slot.role}` : 'Flex'}</span><strong>{data.players[slot.id]?.name}</strong>
              {timing?.lean && timing.lean.kind !== 'middle' && <small className={`dg-timing-label dg-timing-${timing.lean.kind}`}>{TIMING_LABELS[timing.lean.kind]}</small>}</p>
            <div className="dg-chip-row">{heroes.map(r => <HeroChip key={r.heroId} heroId={r.heroId} playerId={slot.id} variant="icon" label={heroCaption(r, data.league)} />)}
              {!heroes.length && <small className="dg-muted">No available heroes on record</small>}</div>
          </div>;
        })}
        {!remaining.length && <p className="dg-muted dg-empty">Everyone has picked.</p>}
        {assigned.size > 0 && <p className="dg-left-picked">{[...assigned].map(([heroId, playerId]) => `${names.get(heroId)} → ${data.players[playerId]?.name}`).join(' · ')}</p>}
      </div>;
    })}</div>
  </section>;
}
