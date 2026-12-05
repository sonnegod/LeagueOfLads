import HeroChip from './HeroChip';
import { leagueScope } from './scouting';

const pct = value => `${Math.round(100 * value)}%`;

// What this roster bans: its opening bans, and the other lineup's heroes it is likely to remove.
export default function BanScouting({ scouting, players, banningName, againstName }) {
  if (!scouting) return null;
  const { league, opening, targets } = scouting;
  return <section className="dg-card dg-bans" aria-label={`${banningName} bans`}>
    <header className="dg-card-header"><h3>Bans</h3><span>{scouting.drafts} roster drafts with bans</span></header>
    <h4>Opening bans <span>before the first pick</span></h4>
    <div className="dg-chip-grid">{opening.map(row => <HeroChip key={row.heroId} heroId={row.heroId} caption={`${row.bans} of ${scouting.openingDrafts} drafts`} />)}</div>
    {!opening.length && <p className="dg-muted dg-empty">{scouting.openingDrafts ? 'No opening ban repeated in at least two drafts.' : 'No complete roster drafts with ban order yet.'}</p>}
    <h4>Likely bans against {againstName}</h4>
    <div className="dg-chip-grid">{targets.map(row => {
      const sincePatch = league.patchIsRecent && league.patch ? `${row.sincePatchGames} since ${league.patch}` : '';
      return <HeroChip key={row.heroId} heroId={row.heroId} playerId={row.playerId}
        caption={`${players[row.playerId]?.name || 'Player'} · ${row.leagueGames} league · ${row.publicGames} pubs`}
        detail={[`ban rate ${pct(row.leagueBanRate)}`, sincePatch, row.facedBans ? `banned vs them ${row.facedBans}/${scouting.facedDrafts}` : ''].filter(Boolean).join(' · ')} />;
    })}</div>
    {!targets.length && <p className="dg-muted dg-empty">No recent league or public pool for these players yet.</p>}
    <small className="dg-footnote">From the other lineup’s heroes (180 days of league games, 30 days of pubs), ordered by league ban rate ({leagueScope(league)}), how much each player relies on the hero, and earlier bans against these players. Counts, not predictions.</small>
  </section>;
}
