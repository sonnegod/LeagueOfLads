export default function DraftEvidence({ evidence }) {
  if (!evidence) return null;
  return <div className="dg-roster-evidence">
    <div className="dg-evidence-heading"><strong>{evidence.score}/100</strong><span>{evidence.label} roster evidence</span></div>
    <progress max={100} value={evidence.score} aria-label="Roster evidence strength" />
    <p className="dg-muted">Evidence strength reflects retained league history, fresh public practice, and experience with this exact roster. It is not a win probability or measured prediction accuracy.</p>
    <ul className="dg-evidence-reasons">{evidence.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
    <div className="dg-table-wrap"><table><thead><tr><th>Player</th><th>Evidence</th><th>League</th><th>Public</th></tr></thead>
      <tbody>{evidence.players.map(player => <tr key={player.playerId}>
        <td>{player.name}<small>Pos {player.role || '?'}</small></td>
        <td title={player.warnings.join(' ')}>{player.score}/100<small>{player.label}</small></td>
        <td title={`${player.leagueGames} recorded games; ${player.retainedLeague.toFixed(1)} retained after age and patch adjustments`}>{player.retainedLeague.toFixed(1)}<small>retained</small></td>
        <td title={`${player.publicGames} recorded public games; ${player.retainedPublic.toFixed(1)} retained and fresh`}>{player.retainedPublic.toFixed(1)}<small>retained</small></td>
      </tr>)}</tbody></table></div>
  </div>;
}
