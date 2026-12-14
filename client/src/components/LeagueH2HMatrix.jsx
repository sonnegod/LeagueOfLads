function teamKey(team) {
  return team.EntryId == null ? `team:${team.TeamId}` : `entry:${team.EntryId}`;
}

export default function LeagueH2HMatrix({teams, matches, name}) {
  const h2hMap = {};
  (Array.isArray(matches) ? matches : []).forEach(row => {
    h2hMap[`${row.TeamA}-${row.TeamB}`] = row;
  });

  return (
    <table
      className={`leaderboard-h2h-table${teams.length >= 10 ? ' is-dense' : ''}`}
      aria-label={`${name} head to head results`}
    >
      <thead>
        <tr>
          <th scope="col">Team</th>
          {teams.map((team, index) => (
            <th key={teamKey(team)} scope="col" title={team.TeamName} aria-label={`${index + 1}: ${team.TeamName}`}>
              {index + 1}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {teams.map((rowTeam, index) => (
          <tr key={teamKey(rowTeam)}>
            <th scope="row"><span className="leaderboard-matrix-row-number" aria-hidden="true">{index + 1}</span>{rowTeam.TeamName}</th>
            {teams.map(colTeam => {
              if (teamKey(rowTeam) === teamKey(colTeam)) {
                return <td key={teamKey(colTeam)} className="leaderboard-h2h-diagonal" aria-label="Same team">—</td>;
              }

              const match = rowTeam.TeamId != null && colTeam.TeamId != null ? (
                h2hMap[`${rowTeam.TeamId}-${colTeam.TeamId}`] ||
                h2hMap[`${colTeam.TeamId}-${rowTeam.TeamId}`]
              ) : null;

              if (!match) {
                return <td key={teamKey(colTeam)} className="leaderboard-h2h-unplayed">0–0</td>;
              }

              const winsRow = match.TeamA === rowTeam.TeamId ? match.WinsA : match.WinsB;
              const winsCol = match.TeamA === rowTeam.TeamId ? match.WinsB : match.WinsA;
              const resultClass = winsRow > winsCol
                ? 'leaderboard-h2h-win'
                : winsRow < winsCol
                  ? 'leaderboard-h2h-loss'
                  : winsRow > 0
                    ? 'leaderboard-h2h-tie'
                    : 'leaderboard-h2h-unplayed';

              return (
                <td key={teamKey(colTeam)} className={resultClass}>
                  {winsRow}–{winsCol}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
