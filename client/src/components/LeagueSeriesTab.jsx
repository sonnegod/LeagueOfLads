import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import MatchResultBadge from './MatchResultBadge';
import MatchResultsTable from './MatchResultsTable';
import { groupLeagueSeries } from '../utils/leagueSeries';
import './LeagueSeriesTab.css';

export function ResultCard({ date, teamOne, teamTwo, winnerSide, result, children }) {
  const [expanded, setExpanded] = useState(false);
  return <section className="league-series-item">
    <button type="button" className="league-series-summary" aria-expanded={expanded}
      onClick={() => setExpanded(previous => !previous)}>
      <span className="league-series-date">{date || 'Date unavailable'}</span>
      <span className="league-series-team">{teamOne}{' '}
        <MatchResultBadge winnerSide={winnerSide} side="r" /></span>
      <span className="league-series-result">{result}</span>
      <span className="league-series-team">{teamTwo}{' '}
        <MatchResultBadge winnerSide={winnerSide} side="d" /></span>
      <span className="league-series-expand" aria-hidden="true">{expanded ? '−' : '+'}</span>
    </button>
    {expanded && <div className="league-series-content">{children}</div>}
  </section>;
}

export function SeriesCard({ series, date = series.DateCreated }) {
  const tied = series.team1Wins === series.team2Wins;
  const winnerSide = series.hasPendingResults || tied ? null : series.team1Wins > series.team2Wins ? 'r' : 'd';
  const pendingStatus = series.SeriesStatus === 'in_progress' ? 'In progress'
    : series.SeriesStatus === 'needs_format' ? 'Format awaiting confirmation' : 'Pending results';
  const score = <>
    <strong>{series.team1Wins} – {series.team2Wins}</strong>
    {series.hasPendingResults ? <small>{pendingStatus}</small> : tied ? <small>Draw</small> : null}
  </>;
  return <ResultCard date={date} teamOne={series.team_one} teamTwo={series.team_two}
    winnerSide={winnerSide} result={score}>
    <Link className="league-series-detail-link" to={`/series/${series.SeriesId}`}>View series</Link>
    <MatchResultsTable matches={series.matches} />
  </ResultCard>;
}

export default function LeagueSeriesTab({ series = [], matches = [] }) {
  const grouped = useMemo(() => groupLeagueSeries(series, matches), [series, matches]);
  if (!matches.length) return <div>No series available.</div>;

  return <div className="league-series-list">
    {grouped.series.map(item => <SeriesCard key={item.SeriesId} series={item} />)}
    {grouped.ungroupedMatches.length > 0 && <section>
      <h2>Other matches</h2>
      <MatchResultsTable matches={grouped.ungroupedMatches} />
    </section>}
  </div>;
}
