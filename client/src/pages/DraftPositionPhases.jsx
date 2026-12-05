export default function DraftPositionPhases({ profile, lineup, players }) {
  const roles = new Map(lineup.filter(player => player.role).map(player => [player.role, players[player.id]?.name]));
  const drafts = (profile?.first.drafts || 0) + (profile?.second.drafts || 0);
  return <section className="dg-panel dg-position-phases" aria-label="Position by pick phase">
    <header><h3>Position by pick phase</h3><span className="dg-muted">{drafts} ordered drafts</span></header>
    <p className="dg-muted">Uses the selected players’ assigned positions, including past games under other team IDs. Historical role swaps are not verified.</p>
    <div className="dg-position-orders">{[['first', 'First pick'], ['second', 'Second pick']].map(([key, label]) => {
      const order = profile?.[key];
      return <section className="dg-position-order" key={key} aria-label={label}>
        <header><h4>{label}</h4><span>{order?.drafts || 0} {order?.drafts === 1 ? 'draft' : 'drafts'}</span></header>
        {order?.drafts > 0 ? <>
          <table className="dg-position-phase-table" aria-label={`${label}: pick phases by selected position`}>
            <thead><tr><th scope="col">Position</th>{[1, 2, 3].map(phase => <th scope="col" key={phase}>Phase {phase}</th>)}<th scope="col">Games</th></tr></thead>
            <tbody>{[1, 2, 3, 4, 5].map(role => {
              const row = order.positions[role];
              return <tr key={role}><th scope="row">Pos {role}<small title={roles.get(role)}>{roles.get(role) || 'Unassigned'}</small></th>
                {row.phases.map((count, phase) => {
                  const share = row.games ? Math.round(100 * count / row.games) : null;
                  return <td key={phase} title={share === null ? 'No mapped picks' : `${count} of ${row.games} mapped games in phase ${phase + 1}`}>
                    <span className={`dg-phase-share${share === null ? ' dg-phase-share-empty' : ''}`} style={{ '--dg-phase-share': `${share || 0}%` }}>{share === null ? '—' : `${share}%`}</span>
                  </td>;
                })}<td>{row.games || '—'}</td></tr>;
            })}</tbody></table>
          {order.unknownPicks > 0 && <small className="dg-source-note">{order.unknownPicks} {order.unknownPicks === 1 ? 'pick' : 'picks'} unmapped: stand-ins, unassigned positions, or missing player data.</small>}
        </> : <p className="dg-muted dg-position-empty">No complete {label.toLowerCase()} drafts for this roster.</p>}
      </section>;
    })}</div>
  </section>;
}
