import { Link } from 'react-router-dom';
import { ChevronRight, Trophy } from 'lucide-react';
import { seasonName } from '../utils/seasonName';
import { leagueTeamLink } from '../utils/leagueTeamLink';

const suffixes = new Intl.PluralRules('en', { type: 'ordinal' });
function ordinal(place) {
  const suffix = { one: 'st', two: 'nd', few: 'rd', other: 'th' };
  return place + suffix[suffixes.select(place)];
}

function finish({ status, first, last }) {
  if (status === 'did_not_qualify') return 'Did not qualify';
  if (status === 'in_progress') return 'In progress';
  return first === last ? ordinal(first) : `${ordinal(first)}–${ordinal(last)}`;
}

export default function PlayerPlacements({ rows, selectedLeague }) {
  const allSeasons = selectedLeague === 'all';
  const placements = allSeasons ? rows : rows.filter(row => String(row.LeagueId) === selectedLeague);
  return <section className="player-placements" aria-label="Playoff placements">
    <h2>Playoff placements</h2>
    {!placements.length && <p>{allSeasons ? 'No playoff results linked to this player yet.'
      : 'No playoff placement recorded for this player this season.'}</p>}
    {placements.map(row => <div className="player-placement" key={`${row.LeagueId}:${row.TeamId}`}>
      <strong data-place={row.first || row.status}>
        {row.first === 1 && <Trophy size={16} aria-hidden="true" />}{finish(row)}
      </strong>
      <Link to={`/league/${row.LeagueId}`}>{seasonName(row.LeagueName)}</Link>
      <Link className="player-placement-team" to={leagueTeamLink(row, row.LeagueId)}>{row.TeamName}</Link>
      <Link className="player-placement-bracket" to={`/league/${row.LeagueId}?tab=playoffs`}
        aria-label={`View ${row.LeagueName} playoff bracket`}>Bracket <ChevronRight size={15} aria-hidden="true" /></Link>
    </div>)}
  </section>;
}
