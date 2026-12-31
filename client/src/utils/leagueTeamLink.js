export function leagueTeamLink(team, leagueId) {
  if (team.TeamId != null) {
    const query = leagueId ? `?leagueId=${encodeURIComponent(leagueId)}` : '';
    return `/team/${team.TeamId}${query}`;
  }
  if (team.TeamSubmissionId != null && team.HasRoster) return `/team/roster/${team.TeamSubmissionId}`;
  return null;
}
