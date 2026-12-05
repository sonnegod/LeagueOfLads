import { orderedDraftPhases } from './draftPositionPhases.js';

// Read published scouting facts, following the selected players across team
// IDs. Keep partial drafts visible without inventing missing actions or order.
export function buildRosterDraftHistory(history, ids) {
  const selected = new Set(ids), result = [];
  for (const match of history.raw) {
    const team = [match.rad, match.dire].map((teamId, side) => ({ teamId, side,
      members: new Set(match.players.filter(player => player.TeamId === teamId && selected.has(player.PlayerId)).map(player => player.PlayerId)) }))
      .find(team => team.members.size >= 3);
    if (!team) continue;
    const draft = (match.draft || []).filter(row => [0, 1].includes(row.side) && [0, 1, false, true].includes(row.isPick)
      && Number.isSafeInteger(row.heroId) && row.heroId > 0);
    if (!draft.length) continue;
    const ordered = draft.every(row => Number.isInteger(row.draftOrder) && row.draftOrder >= 0)
      && new Set(draft.map(row => row.draftOrder)).size === draft.length;
    const complete = orderedDraftPhases(match.draft);
    const phases = new Map(complete?.picks.map(row => [row.heroId, row.phase + 1]) || []);
    const base = complete ? Math.min(...draft.map(row => row.draftOrder)) : 0;
    const actions = (ordered ? [...draft].sort((a, b) => a.draftOrder - b.draftOrder) : draft).map(row => {
      const teamId = row.side === 0 ? match.rad : match.dire;
      const owners = row.isPick ? match.players.filter(player => player.TeamId === teamId && player.HeroId === row.heroId) : [];
      return { heroId: row.heroId, side: row.side === team.side ? 'selected' : 'opponent', isPick: Boolean(row.isPick),
        order: ordered ? row.draftOrder - base + 1 : null, phase: phases.get(row.heroId) || null,
        playerId: owners.length === 1 ? owners[0].PlayerId : null };
    });
    result.push({ matchId: match.id, leagueId: match.leagueId, date: match.kickoff || match.date,
      selectedTeamId: team.teamId, opponentTeamId: team.side === 0 ? match.dire : match.rad,
      selectedSide: team.side === 0 ? 'Radiant' : 'Dire', rosterPlayers: team.members.size,
      won: match.winner === team.teamId, firstPick: complete ? complete.firstSide === team.side : null,
      complete: Boolean(complete), ordered, actions });
  }
  return result.sort((a, b) => Date.parse(b.date) - Date.parse(a.date) || b.matchId - a.matchId);
}
