import HeroChip from './HeroChip';

// How a roster plays, from parsed league games: game flow, objectives, lanes, items, form.
// All observations with their sample sizes; nothing here is a prediction.
const num = (n, d = 1) => typeof n === 'number' && Number.isFinite(n) ? n.toFixed(d) : '—';
const share = (n, d) => d ? `${num(100 * n / d, 0)}%` : '—';
const record = r => r?.games ? `${r.wins}–${r.games - r.wins} · ${share(r.wins, r.games)}` : 'No sample';
const minutes = n => n === null || n === undefined ? '—' : `${Math.floor(Math.round(n) / 60)}:${String(Math.round(n) % 60).padStart(2, '0')}`;
const METRICS = [['gpm', 'GPM'], ['xpm', 'XPM'], ['kp', 'Kill participation', true], ['netShare', 'Farm share', true], ['damageShare', 'Damage share', true],
  ['damageMin', 'Hero damage/min'], ['towerMin', 'Tower damage/min'], ['healMin', 'Healing/min'], ['gold10', 'Gold @10'], ['xp10', 'XP @10'], ['lh10', 'LH @10'],
  ['laneDelta', 'Gold @10 vs hero/lane baseline'], ['wards', 'Observers placed'], ['sentries', 'Sentries placed'], ['stacks', 'Camps stacked'], ['stuns', 'Stun seconds']];

export default function Playstyle({ data, config, side }) {
  const intel = data.intelligence?.[side];
  if (!intel) return <section className="dg-card"><p className="dg-muted">No parsed game history for this roster yet.</p></section>;
  const player = id => data.players[id]?.name || id;
  const lineup = config.lineups[side];
  return <div className="dg-playstyle">
    <div className="dg-card-row">
      <section className="dg-card"><header className="dg-card-header"><h3>Game flow</h3><span>{intel.timeline.coverage.timeline}/{intel.timeline.coverage.eligible} games with timelines</span></header>
        <div className="dg-stats">
          <div><strong>{num(intel.timeline.gold10.value, 0)}</strong><small>Average gold lead @10 · {intel.timeline.gold10.samples} games</small></div>
          <div><strong>{record(intel.timeline.leadConversion)}</strong><small>Converted +3,000 gold leads @20</small></div>
          <div><strong>{record(intel.timeline.comebacks)}</strong><small>Won from −2,000 gold @20</small></div>
          <div><strong>{share(intel.timeline.fights.converted, intel.timeline.fights.wins)}</strong><small>Won fights followed by a tower or Roshan within 120s · {intel.timeline.fights.wins} fights</small></div>
        </div>
        <table className="dg-table"><thead><tr><th>First objective</th><th>Secured</th><th>Won after</th><th>Median time</th></tr></thead><tbody>
          {Object.entries(intel.timeline.objectives).map(([key, r]) => <tr key={key}><td>{key === 'firstBlood' ? 'First blood' : key}</td><td>{r.first}/{r.eligible}</td><td>{share(r.wins, r.first)}</td><td>{minutes(r.medianSeconds)}</td></tr>)}
        </tbody></table>
        <small className="dg-footnote">Missing replays are left out of each count. Objective follow-up is an association.</small>
      </section>
      <section className="dg-card"><header className="dg-card-header"><h3>Form & roster</h3><span>league games</span></header>
        <div className="dg-stats">
          <div><strong>{record(intel.form.recent)}</strong><small>Last 10 team games</small></div>
          <div><strong>{record(intel.form.previous)}</strong><small>Previous 10</small></div>
          <div><strong>{record(intel.chemistry.exact)}</strong><small>These five together, any team</small></div>
          <div><strong>{intel.teamGames}</strong><small>Team-ID games · {intel.current.games} this patch</small></div>
        </div>
        <h4>Game length</h4>
        <div className="dg-tags">{intel.durations.map(r => <span key={r.label}>{r.label}: {record(r)}</span>)}</div>
        <h4>Players together</h4>
        <div className="dg-tags">{intel.chemistry.overlaps.map(r => <span key={r.players}>{r.players}+ together: {record(r)}</span>)}</div>
      </section>
    </div>
    <section className="dg-card"><header className="dg-card-header"><h3>Player style</h3><span>last 10 league games each, with sample counts</span></header>
      <div className="dg-table-scroll"><table className="dg-table dg-style-table"><thead><tr><th>Metric</th>{lineup.map(p => <th key={p.id}>{player(p.id)}{p.role ? <small>Pos {p.role}</small> : null}</th>)}</tr></thead>
        <tbody>{METRICS.map(([key, label, percent]) => <tr key={key}><th>{label}</th>{lineup.map(p => {
          const r = intel.players[p.id]?.stats[key];
          return <td key={p.id}>{!r || r.value === null ? '—' : percent ? `${num(100 * r.value, 0)}%` : num(r.value, key.includes('Share') ? 2 : key.endsWith('10') || key === 'gpm' || key === 'xpm' ? 0 : 1)}<small>{r?.samples ?? 0}</small></td>;
        })}</tr>)}</tbody></table></div>
      <small className="dg-footnote">Lane classification is not a numbered position. Hero/lane baselines need 5 other-player games in the same patch.</small>
    </section>
    <section className="dg-card"><header className="dg-card-header"><h3>Recent hero results</h3><span>per player</span></header>
      {lineup.map(p => <div className="dg-player-line" key={p.id}><strong>{player(p.id)}<small>Last 10: {record(intel.players[p.id]?.form.recent)}</small></strong>
        <div className="dg-chip-row">{(intel.players[p.id]?.heroForm || []).slice(0, 6).map(r => <HeroChip key={r.heroId} heroId={r.heroId} playerId={p.id} variant="icon" label={`${r.games} games · ${record(r)}`} />)}</div></div>)}
    </section>
    {/* Useful for in-game expectations (when the carry's BKB lands), not for the draft itself, so it stays folded away. */}
    <details className="dg-card dg-fold"><summary><h3>Item timings</h3><span>median first purchase, among buyers · for in-game prep</span></summary>
      {lineup.map(p => <div className="dg-player-line" key={p.id}><strong>{player(p.id)}</strong>
        <div className="dg-tags">{(intel.players[p.id]?.items || []).map(r => <span key={r.item}>{r.item.replaceAll('_', ' ')} {minutes(r.seconds)} · {r.buyers}</span>)}</div>
        {!intel.players[p.id]?.items.length && <small className="dg-muted">No purchase timelines.</small>}</div>)}
    </details>
  </div>;
}
