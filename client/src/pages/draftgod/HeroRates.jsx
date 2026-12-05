import { useMemo, useState } from 'react';
import HeroChip from './HeroChip';
import { useWorkspace } from './workspace';
import { heroDraftRates, leagueScope } from './scouting';
import { frac, pct, record } from './api';

const VIEWS = [['contested', 'Most contested'], ['against', 'Banned against them'], ['picks', 'Their picks'], ['bans', 'Their bans']];
// The league comparison stays in the tooltip; the outline color says which kind of ban it is.
const banKind = r => r.leagueShare === null ? '' : `${r.targeted ? 'Aimed at them' : 'Meta ban'} · league bans it ${pct(r.leagueShare, 1)}`;

// How often each hero shows up in this roster's drafts and how they did. Heroes other teams keep
// banning against them come first, next to how often the roster takes the hero when it is left open.
export default function HeroRates({ drafts, teamName }) {
  const { names, data } = useWorkspace();
  const [view, setView] = useState('contested'), [all, setAll] = useState(false);
  const rows = useMemo(() => heroDraftRates(drafts, data.league), [drafts, data.league]);
  const total = drafts.length, wins = drafts.filter(d => d.won).length;
  const leads = rows.filter(r => r.respected)
    .sort((a, b) => Number(b.targeted) - Number(a.targeted) || b.against - a.against || b.picks - a.picks || a.heroId - b.heroId).slice(0, 6);
  const sorted = rows.filter(r => r[view] > 0).sort((a, b) => b[view] - a[view] || b.contested - a.contested || a.heroId - b.heroId);
  const shown = all ? sorted : sorted.slice(0, 12);
  const kind = r => r.respected ? r.targeted ? 'dg-ban-targeted' : 'dg-ban-meta' : '';
  const count = (n, key) => <td className={view === key ? 'dg-rates-focus' : ''}>{n ? frac(n, total) : <span className="dg-muted">—</span>}</td>;
  const result = (w, games, key) => <td className={`${games < 3 ? 'dg-rates-thin' : ''}${view === key ? ' dg-rates-focus' : ''}`}
    title={games ? `Won ${w} of ${games}` : ''}>{record(w, games)}</td>;
  return <section className="dg-card dg-rates" aria-label={`${teamName} hero pick and ban rates`}>
    <header className="dg-card-header"><h3>Pick & ban rates</h3><span>{total} drafts · {teamName} went {record(wins, total)} ({pct(wins, total)})</span></header>
    {leads.length > 0 && <div className="dg-leads">
      <h4>Banned out by opponents
        <span className="dg-ban-legend"><i className="dg-ban-targeted" />aimed at them<i className="dg-ban-meta" />league-wide ban</span></h4>
      <div className="dg-chip-grid dg-leads-grid">{leads.map(r => <HeroChip key={r.heroId} heroId={r.heroId} className={kind(r)} label={banKind(r)}
        caption={`Banned ${frac(r.against, total)} · Picked ${frac(r.picks, total)} · Total ${frac(r.against + r.picks, total)}`}
        detail={r.open ? `Picked ${frac(r.picks, r.open)} when open${r.picks ? ` · ${record(r.pickWins, r.picks)}` : ''}` : 'Never left open'} />)}</div>
    </div>}
    <nav className="dg-segments" aria-label="Sort heroes by">{VIEWS.map(([key, label]) => <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}</nav>
    {total ? <div className="dg-table-scroll"><table className="dg-table dg-rates-table">
      <thead><tr><th>Hero</th><th>Picked</th><th>Record</th><th title="Not banned by either side and not taken by the other team">Picked when open</th>
        <th>Banned by them</th><th>Banned against them</th><th>Record when banned</th><th>Usual phase</th></tr></thead>
      <tbody>{shown.map(r => <tr key={r.heroId}>
        <th scope="row" className={kind(r)} title={banKind(r)}><HeroChip heroId={r.heroId} variant="icon" label={banKind(r)} /><span>{names.get(r.heroId)}</span></th>
        {count(r.picks, 'picks')}{result(r.pickWins, r.picks, 'picks')}
        <td className={r.open < 3 ? 'dg-rates-thin' : ''}>{r.open ? frac(r.picks, r.open) : '—'}</td>
        {count(r.bans, 'bans')}{count(r.against, 'against')}{result(r.againstWins, r.against, 'against')}
        <td>{r.usualPhase ? `Phase ${r.usualPhase}` : r.picks ? <span className="dg-muted">varies</span> : ''}</td>
      </tr>)}</tbody></table></div> : <p className="dg-muted dg-empty">No drafts on record for this roster.</p>}
    {sorted.length > 12 && <button type="button" className="dg-link-button" onClick={() => setAll(v => !v)}>{all ? 'Show top 12' : `Show all ${sorted.length} heroes`}</button>}
    <small className="dg-footnote">League drafts with 3+ of these players, this season and last. Banned out: banned against them in 3+ drafts and a third of all drafts. Open: not banned by either side or taken by the other team. Aimed at them: banned against them well above the league’s rate ({data.league ? leagueScope(data.league) : 'no league window'}). Records under 3 games are dimmed.</small>
  </section>;
}
