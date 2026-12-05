import { useState } from 'react';
import { phaseBaseline, phaseTags } from './scouting';

const ORDERS = [['all', 'All drafts'], ['first', 'First pick'], ['second', 'Second pick']];

// Both pick orders added together: drafts, per-position phase counts and unmapped picks.
function combined(profile) {
  const orders = [profile?.first, profile?.second].filter(Boolean);
  const positions = Object.fromEntries([1, 2, 3, 4, 5].map(role => {
    const rows = orders.map(order => order.positions?.[role]).filter(Boolean);
    return [role, { phases: [0, 1, 2].map(i => rows.reduce((sum, row) => sum + (row.phases[i] || 0), 0)), games: rows.reduce((sum, row) => sum + (row.games || 0), 0) }];
  }));
  return { drafts: orders.reduce((sum, order) => sum + (order.drafts || 0), 0), unknownPicks: orders.reduce((sum, order) => sum + (order.unknownPicks || 0), 0), positions };
}

// When each position gets its hero, from earlier drafts of the selected players together (3+).
// All drafts by default; split by first or second pick on demand. Historical role swaps are not verified.
export default function PickPhases({ profile, lineup, players, order: thisGame = null }) {
  const [view, setView] = useState('all');
  const roles = new Map(lineup.filter(player => player.role).map(player => [player.role, players[player.id]?.name]));
  const tables = { all: combined(profile), first: profile?.first, second: profile?.second };
  const table = tables[view], base = phaseBaseline(table?.positions), tags = phaseTags(table?.positions);
  return <section className="dg-card dg-pick-phases" aria-label="Position by pick phase">
    <header className="dg-card-header"><h3>When each position picks</h3><span>{tables.all.drafts} ordered drafts</span></header>
    <nav className="dg-segments" aria-label="Pick order">{ORDERS.map(([key, label]) => <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>
      {label}<small>{tables[key]?.drafts || 0}{thisGame === key ? ' · this game' : ''}</small></button>)}</nav>
    {table?.drafts > 0 ? <>
      <table className="dg-phase-table" aria-label={`${ORDERS.find(([key]) => key === view)[1]}: pick phases by position`}>
        <thead><tr><th scope="col">Position</th>{[1, 2, 3].map(phase => <th scope="col" key={phase}>Phase {phase}</th>)}<th scope="col">Games</th></tr></thead>
        <tbody>{[1, 2, 3, 4, 5].map(role => {
          const row = table.positions[role] || { phases: [0, 0, 0], games: 0 }, lean = tags[role];
          return <tr key={role}><th scope="row">Pos {role}<small title={roles.get(role)}>{roles.get(role) || 'Unassigned'}</small></th>
            {row.phases.map((count, phase) => {
              const share = row.games ? Math.round(100 * count / row.games) : null;
              return <td key={phase} title={share === null ? 'No mapped picks' : `${count} of ${row.games} mapped games in phase ${phase + 1} · team average ${Math.round(100 * base[phase])}%`}>
                <span className={`dg-phase-share${share === null ? ' dg-phase-share-empty' : ''}${lean?.phase === phase + 1 ? ' dg-phase-share-strong' : ''}`} style={{ '--dg-phase-share': `${share || 0}%` }}>{share === null ? '—' : `${share}%`}</span>
              </td>;
            })}<td>{row.games || '—'}</td></tr>;
        })}</tbody>
        <tfoot><tr><th scope="row">Team average</th>{base.map((share, phase) => <td key={phase}>{Math.round(100 * share)}%</td>)}<td /></tr></tfoot></table>
      <small className="dg-footnote">Highlighted: the position most often picked in phase 1 and the one most often picked in phase 3 (5+ drafts, 2+ picks in that phase), and any position picked in phase 2 at least 85% of the time.</small>
      {table.unknownPicks > 0 && <small className="dg-footnote">{table.unknownPicks} {table.unknownPicks === 1 ? 'pick' : 'picks'} unmapped: stand-ins, unassigned positions, or missing player data.</small>}
    </> : <p className="dg-muted dg-empty">{view === 'all' ? 'No ordered drafts for this roster yet.' : `No complete ${ORDERS.find(([key]) => key === view)[1].toLowerCase()} drafts for this roster.`}</p>}
  </section>;
}
