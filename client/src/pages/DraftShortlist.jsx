import HeroDisplay from '../components/HeroDisplay';
import { DRAFT_PLAN_SECTIONS, draftTargetSection } from '../../../shared/draftPlan.js';

export default function DraftShortlist({ data, state, action, onHeroChange, onPlayerChange, busy, onPlan }) {
  const { config, board, plan } = state, names = new Map(data.heroes.map(h => [h.id, h.name]));
  const used = new Set(board.map(r => r.heroId));
  const target = action?.type === 'ban' ? action.side === 'our' ? 'opponent' : 'our' : action?.side;
  const planned = (plan?.targets || []).filter(r => !used.has(r.heroId) && (action?.type === 'ban' ? r.kind === 'ban' && target === 'opponent' : target === 'our' && r.kind !== 'ban'));
  const choose = (heroId, playerId) => { onHeroChange(String(heroId)); onPlayerChange(action?.type === 'pick' && playerId ? String(playerId) : ''); };
  return <div className="dg-draft-shortlist"><header><h2>{action?.type === 'ban' ? 'Ban shortlist' : 'Pick shortlist'}</h2><button type="button" onClick={onPlan}>Edit plan</button></header>
    {plan?.goals && <p className="dg-draft-goal">{plan.goals}</p>}
    {planned.map(row => <button type="button" className="dg-planned-choice" key={row.heroId} disabled={busy} onClick={() => choose(row.heroId, row.playerId)}>
      <HeroDisplay heroId={row.heroId} heroName={names.get(row.heroId)} iconSize={28} link={false} /><small>{DRAFT_PLAN_SECTIONS[draftTargetSection(row)]}{row.playerId ? ` · ${data.players[row.playerId]?.name}` : ''}{row.note ? ` · ${row.note}` : ''}</small></button>)}
    {!planned.length && <p className="dg-muted">No available plan heroes for this action. Use the recorded pools below or search on the board.</p>}
    {target && <details open className="dg-shortlist-pools"><summary>{target === 'our' ? 'Our' : 'Opponent'} player pools</summary>{config.lineups[target].map(p => {
      const player = data.players[p.id];
      const ids = [...new Set([...(player.confirmedHeroes || []), ...player.heroes.filter(h => !player.excludedHeroes?.includes(h.id)).map(h => h.id), ...player.publicHeroes.map(h => h.id)])].filter(id => !used.has(id) && !player.excludedHeroes?.includes(id)).slice(0, 5);
      return <div className="dg-shortlist-player" key={p.id}><strong>{player.name}<small>{p.role ? `Pos ${p.role}` : 'Flex'}</small></strong><div>{ids.map(id => <button type="button" key={id} disabled={busy} title={`Preview ${names.get(id)} for ${player.name}`} onClick={() => choose(id, p.id)}><HeroDisplay heroId={id} heroName={names.get(id)} iconSize={26} showName={false} link={false} /></button>)}</div></div>;
    })}</details>}
    {!action && <p className="dg-muted">Draft complete. Save an alternative to explore another plan.</p>}
  </div>;
}
