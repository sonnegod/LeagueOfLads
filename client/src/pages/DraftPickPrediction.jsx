import { useMemo, useState } from 'react';
import HeroDisplay from '../components/HeroDisplay';
import { predictTeamPicks } from '../../../shared/draftTendencies.js';

export default function DraftPickPrediction({ data, config, board, sequence, index }) {
  const next = sequence.slice(index).find(step => step.type === 'pick');
  const [selectedSide, setSelectedSide] = useState(null);
  const side = selectedSide || next?.side;
  const observed = useMemo(() => board.slice(0, index).map((entry, i) => ({ ...entry, ...sequence[i] })), [board, sequence, index]);
  const predictions = useMemo(() => side ? predictTeamPicks(data, config, observed, side, { limit: 5 }) : [], [data, config, observed, side]);
  const names = new Map(data.heroes.map(h => [h.id, h.name]));
  if (!next) return <p className="dg-muted">No picks remain in this draft.</p>;
  return <div className="dg-pick-prediction">
    <label className="dg-predicted-team">Team<select aria-label="Predicted team" value={side} onChange={event => setSelectedSide(event.target.value)}>
      <option value="our">{data.teams[config.ourTeam].name}</option><option value="opponent">{data.teams[config.opponentTeam].name}</option>
    </select></label>
    <p className="dg-muted">Experimental choice model. These are expected selections, separate from our recommended picks. Remaining bans can change the ranking.</p>
    {predictions.map((row, i) => <article className="dg-recommendation" key={row.heroId}>
      <div className="dg-predicted-hero"><span className="dg-muted">#{i + 1}</span><HeroDisplay heroId={row.heroId} heroName={names.get(row.heroId)} iconSize={27} link={false} /></div>
      <div className="dg-rec-meta"><span>{data.players[row.playerId]?.name}{row.role ? ` · Pos ${row.role}` : ''}</span><span>{row.evidence.label} player evidence</span></div>
      <details><summary>Why this pick?</summary><ul>{row.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
        {row.signals.usedGlobal && <p className="dg-muted">Smoothed public preference: {row.signals.publicAffinity.toFixed(1)}× global selection share. Global hero win rate: {(100 * row.signals.globalWinRate).toFixed(1)}%.</p>}
        <p className="dg-muted">Ordering is a model ranking, not a calibrated pick probability.</p>
      </details>
    </article>)}
    {!predictions.length && <p className="dg-muted">No observed player pools can support another pick with these assignments.</p>}
    <details><summary>Global baseline & coverage</summary>
      <p className="dg-muted">{data.globalMeta?.usable ? `Collected ${new Date(data.globalMeta.observedAt).toLocaleString()}.` : 'No usable global snapshot at this cutoff; league popularity supplies the prior.'}</p>
      <p className="dg-muted">{data.globalMeta?.scope} Public practice and draft selection are different evidence; a global trend does not establish that this team has practiced a hero together.</p>
    </details>
  </div>;
}
