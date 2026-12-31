import test from 'node:test';
import assert from 'node:assert/strict';
import { groupLeagueSeries, seriesMatchesForDisplay, teamResultsForDisplay } from '../client/src/utils/leagueSeries.js';

const series = [
  { SeriesId: 3, Team1: 10, Team2: 20, team_one: 'Old name', team_two: 'Second' },
  { SeriesId: 2, Team1: 10, Team2: 20 },
  { SeriesId: 1, Team1: 10, Team2: 20 },
];

function match(MatchId, SeriesId, RadiantTeamId, DireTeamId, WinnerSide) {
  return { MatchId, SeriesId, RadiantTeamId, DireTeamId, WinnerSide,
    RadiantTeamName: RadiantTeamId === 10 ? 'First' : 'Second',
    DireTeamName: DireTeamId === 10 ? 'First' : 'Second', matchPlayers: [{ PlayerId: 100 }] };
}

test('series scores follow team identity across side swaps and keep match details', () => {
  const matches = [
    match(302, '3', 20, 10, 'd'),
    match(301, 3, 10, 20, 'r'),
    match(303, 3, 20, 10, 'r'),
    match(201, 2, 10, 20, 'r'),
    match(202, 2, 20, 10, 'r'),
  ];
  const grouped = groupLeagueSeries(series, matches);
  assert.deepEqual(grouped.series.map(item => item.SeriesId), [3, 2]);
  assert.deepEqual(grouped.series.map(item => [item.team1Wins, item.team2Wins]), [[2, 1], [1, 1]]);
  assert.deepEqual(grouped.series[0].matches.map(item => item.MatchId), [301, 302, 303]);
  assert.equal(grouped.series[0].team_one, 'First');
  assert.equal(grouped.series[0].matches[0], matches[1]);
  assert.equal(grouped.series[0].hasPendingResults, false);
  assert.deepEqual(grouped.ungroupedMatches, []);
  assert.equal(matches[0].MatchId, 302);
  assert.equal(series[0].matches, undefined);
});

test('unknown results stay pending and matches without saved series remain visible', () => {
  const matches = [match(301, 3, 10, 20, 'r'), match(302, 3, 20, 10, null),
    match(401, null, 10, 20, 'd'), match(402, 99, 10, 20, 'r')];
  const grouped = groupLeagueSeries(series, matches);
  assert.equal(grouped.series[0].team1Wins, 1);
  assert.equal(grouped.series[0].team2Wins, 0);
  assert.equal(grouped.series[0].hasPendingResults, true);
  assert.deepEqual(grouped.ungroupedMatches.map(item => item.MatchId), [401, 402]);
  assert.deepEqual(groupLeagueSeries([], []), { series: [], ungroupedMatches: [] });
});

test('recent series API games use the shared card format and score correctly across side swaps', () => {
  const data = [{ ...series[0], seriesMatches: [
    { MatchId: 301, rad_team_id: 10, dire_team_id: 20, rad_team_name: 'First', dire_team_name: 'Second', WinnerSide: 'r', Duration: 1800 },
    { MatchId: 302, rad_team_id: 20, dire_team_id: 10, rad_team_name: 'Second', dire_team_name: 'First', WinnerSide: 'r', Duration: 2400 },
  ] }];
  const matches = seriesMatchesForDisplay(data);
  const result = groupLeagueSeries(data, matches).series[0];
  assert.deepEqual([result.team1Wins, result.team2Wins], [1,1]);
  assert.deepEqual(matches.map(match => match.SeriesId), [3,3]);
  assert.equal(matches[1].RadiantTeamName, 'Second');
  assert.equal(matches[1].DireTeamId, 10);
  assert.equal(matches[0].Duration, 1800);
  assert.equal(data[0].seriesMatches[0].SeriesId, undefined);
  assert.deepEqual(seriesMatchesForDisplay([{ SeriesId: 99 }]), []);
});

function teamMatch(MatchId, DatePlayed, StartTimeUtc = null) {
  return { MatchId, DatePlayed, StartTimeUtc, rad_team_id: 10, dire_team_id: 20,
    rad_team_name: 'First', dire_team_name: 'Second', WinnerSide: 'd', LeagueId: 21, LeagueName: 'Season 21' };
}

test('legacy team games use the Eastern play date and retain games with no recorded date', () => {
  const matches = [
    teamMatch(102, null),
    teamMatch(101, null, Date.parse('2024-06-01T01:30:00Z') / 1000),
    teamMatch(103, '2024-06-01'),
  ];
  const results = teamResultsForDisplay([], matches);
  assert.deepEqual(results.map(row => row.match.MatchId), [103, 102, 101]);
  assert.equal(results[2].match.playedOn, '2024-05-31');
  assert.equal(results[2].match.RadiantTeamName, 'First');
  assert.equal(results[2].match.DireTeamId, 20);
  assert.equal(results[2].match.WinnerSide, 'd');
  assert.equal(results[2].match.LeagueName, 'Season 21');
  assert.equal(matches[1].playedOn, undefined);
  assert.deepEqual(teamResultsForDisplay([], []), []);
});

test('team results interleave games and complete series by latest play time without repeating games', () => {
  const matches = [
    teamMatch(404, '2026-09-11T01:00:00Z'),
    teamMatch(402, '2026-09-11T02:00:00Z'),
    teamMatch(403, null, Date.parse('2026-09-11T03:00:00Z') / 1000),
    teamMatch(400, '2026-09-11T04:00:00Z'),
    teamMatch(405, '2026-09-09'),
  ];
  const saved = [
    { ...series[0], DateCreated: '2026-09-12', seriesMatches: [matches[4]] },
    { ...series[1], DateCreated: '2026-09-08', seriesMatches: [
      { MatchId: '403', Duration: 2400 }, { MatchId: 404, Duration: 2100 },
    ] },
    { ...series[2], seriesMatches: [] },
  ];
  const results = teamResultsForDisplay(saved, matches);
  assert.deepEqual(results.map(row => row.series?.SeriesId ?? row.match.MatchId), [400, 2, 402, 3]);
  assert.deepEqual(results[1].series.matches.map(game => game.MatchId), [404, 403]);
  assert.equal(results[1].series.team2Wins, 2);
  assert.equal(results[1].latest.playedOn, '2026-09-10');
  assert.equal(results[1].latest.Duration, 2400);
});

test('team results fall back to the series date and break same-day ties by match ID', () => {
  const saved = [{ ...series[0], DateCreated: '2026-10-01', seriesMatches: [teamMatch(202, null)] }];
  const results = teamResultsForDisplay(saved, [
    teamMatch(201, '2026-10-01'), teamMatch(204, '2026-09-30'), teamMatch(203, '2026-10-01'),
  ]);
  assert.deepEqual(results.map(row => row.latest.MatchId), [203, 202, 201, 204]);
  assert.equal(results[1].series.SeriesId, 3);
});
