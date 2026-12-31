import { Link } from 'react-router-dom';
import { ArrowUpRight, ChevronRight, Trophy } from 'lucide-react';
import { seasonName } from '../utils/seasonName';
import { leagueTeamLink } from '../utils/leagueTeamLink';

const month = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'America/New_York' });

export default function SeasonCard({ season, accent }) {
  const { LeagueId, LeagueName, Active, WinnerTeamId, WinnerTeamName, LastMatchId, HasPlayoffs } = season;
  const champion = WinnerTeamName || `Team ${WinnerTeamId}`;
  return <article className="directory-card" style={{ '--accent': accent }}>
    <div className="directory-identity">
      <div className="directory-profile">
        <h2>
          <Link to={`/league/${LeagueId}`} title={LeagueName}>{seasonName(LeagueName)}</Link>
          {!!Active && <span className="season-active">Active</span>}
        </h2>
        <span>{season.FirstGame ? `First game · ${month.format(season.FirstGame * 1000)}`
          : season.GamesPlayed ? 'Date unavailable' : 'No games recorded'}</span>
      </div>
      <ArrowUpRight size={17} aria-hidden="true" />
    </div>
    <dl className="directory-stats">
      <div><dt>Teams</dt><dd>{season.Teams}</dd></div>
      <div><dt>Players</dt><dd>{season.Players}</dd></div>
      <div><dt>Games</dt><dd>{season.GamesPlayed}</dd></div>
    </dl>
    <div className="season-champion">
      <Trophy size={16} aria-hidden="true" />
      {WinnerTeamId ? <Link to={leagueTeamLink({ TeamId: WinnerTeamId }, LeagueId)} title={champion} aria-label={`Champion: ${champion}`}>{champion}</Link>
        : Active ? HasPlayoffs ? 'Playoffs in progress' : 'Season in progress' : 'Champion unavailable'}
    </div>
    <div className="directory-footer">
      <span>Last match {LastMatchId ? <Link to={`/match/${LastMatchId}`}>{LastMatchId}</Link> : '—'}</span>
      <Link className="directory-action" to={`/league/${LeagueId}${HasPlayoffs ? '?tab=playoffs' : ''}`}>
        {HasPlayoffs ? 'Playoffs' : 'Season'} <ChevronRight size={15} aria-hidden="true" />
      </Link>
    </div>
  </article>;
}
