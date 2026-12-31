import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ResultCard, SeriesCard } from './LeagueSeriesTab';
import LeagueMatchDetails from './LeagueMatchDetails';
import { teamResultsForDisplay } from '../utils/leagueSeries';

const gameTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit',
});

function GameCard({ match }) {
  const date = match.startedAt ? <time dateTime={new Date(match.startedAt).toISOString()}>
    {match.playedOn} <span className="league-game-time">{gameTime.format(match.startedAt)} ET</span>
  </time> : match.playedOn;
  return <ResultCard date={date} teamOne={match.RadiantTeamName} teamTwo={match.DireTeamName}
    winnerSide={match.WinnerSide} result={<strong>Game</strong>}>
    <div className="league-game-links">
      <Link to={`/match/${match.MatchId}`}>View match {match.MatchId}</Link>
      {match.LeagueName && <Link to={`/league/${match.LeagueId}`}>{match.LeagueName}</Link>}
    </div>
    <LeagueMatchDetails match={match} />
  </ResultCard>;
}

export default function TeamRecentMatches({ series = [], matches = [] }) {
  const results = useMemo(() => teamResultsForDisplay(series, matches), [series, matches]);
  if (!results.length) return <div>No recent series or games available.</div>;

  return <div className="league-series-list">
    {results.map(({ series, match, latest }) => series
      ? <SeriesCard key={`series:${series.SeriesId}`} series={series} date={latest.playedOn} />
      : <GameCard key={`match:${match.MatchId}`} match={match} />)}
  </div>;
}
