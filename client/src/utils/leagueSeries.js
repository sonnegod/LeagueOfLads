function matchForDisplay(match) {
  return {
    ...match,
    RadiantTeamId: match.rad_team_id,
    RadiantTeamName: match.rad_team_name,
    DireTeamId: match.dire_team_id,
    DireTeamName: match.dire_team_name,
  };
}

export function seriesMatchesForDisplay(series) {
  return series.flatMap(item => (item.seriesMatches || []).map(match => ({
    ...matchForDisplay(match),
    SeriesId: item.SeriesId,
  })));
}

const easternDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });

function compareMatchIds(a, b) {
  return Number(a.MatchId) - Number(b.MatchId);
}

function comparePlayed(a, b) {
  if (a.startedAt && b.startedAt) return a.startedAt - b.startedAt || compareMatchIds(a, b);
  if (a.playedOn && b.playedOn && a.playedOn !== b.playedOn) return a.playedOn.localeCompare(b.playedOn);
  // Some legacy games have no date at all. Match IDs still give their relative order.
  return compareMatchIds(a, b);
}

export function teamResultsForDisplay(series, teamMatches) {
  // The team query supplies play times, while the series query supplies membership.
  const games = new Map(seriesMatchesForDisplay(series).map(match => [String(match.MatchId), match]));
  for (const match of teamMatches) {
    const id = String(match.MatchId);
    games.set(id, matchForDisplay({ ...games.get(id), ...match }));
  }
  for (const game of games.values()) {
    // Older DatePlayed values are calendar dates in Eastern time, not UTC timestamps.
    if (game.StartTimeUtc > 0) game.startedAt = game.StartTimeUtc * 1000;
    else if (game.DatePlayed?.length > 10) game.startedAt = Date.parse(game.DatePlayed);
    game.playedOn = game.startedAt ? easternDate.format(game.startedAt) : game.DatePlayed;
  }

  const grouped = groupLeagueSeries(series, games.values(), comparePlayed);
  const results = [
    ...grouped.series.map(item => {
      const latest = item.matches.at(-1);
      return { series: item, latest: { ...latest, playedOn: latest.playedOn || item.DateCreated } };
    }),
    ...grouped.ungroupedMatches.map(match => ({ match, latest: match })),
  ];
  return results.sort((a, b) => comparePlayed(b.latest, a.latest));
}

export function groupLeagueSeries(series, matches, compareMatches = compareMatchIds) {
  const byId = new Map(series.map(item => [String(item.SeriesId), { ...item, matches: [] }]));
  const ungroupedMatches = [];
  for (const match of matches) {
    const parent = byId.get(String(match.SeriesId));
    if (parent) parent.matches.push(match);
    else ungroupedMatches.push(match);
  }

  const groups = [...byId.values()].filter(item => item.matches.length > 0).map(item => {
    item.matches.sort(compareMatches);
    let team1Wins = 0;
    let team2Wins = 0;
    for (const match of item.matches) {
      const winnerId = match.WinnerSide === 'r' ? match.RadiantTeamId
        : match.WinnerSide === 'd' ? match.DireTeamId : null;
      if (winnerId == null) continue;
      if (String(winnerId) === String(item.Team1)) team1Wins += 1;
      else if (String(winnerId) === String(item.Team2)) team2Wins += 1;
    }
    const firstMatch = item.matches[0];
    const teamName = teamId => String(firstMatch.RadiantTeamId) === String(teamId)
      ? firstMatch.RadiantTeamName : String(firstMatch.DireTeamId) === String(teamId)
        ? firstMatch.DireTeamName : null;
    return {
      ...item,
      team_one: teamName(item.Team1) || item.team_one,
      team_two: teamName(item.Team2) || item.team_two,
      team1Wins,
      team2Wins,
      hasPendingResults: team1Wins + team2Wins < item.matches.length||Boolean(item.SeriesStatus&&item.SeriesStatus!=='completed'),
    };
  });
  return { series: groups, ungroupedMatches };
}
