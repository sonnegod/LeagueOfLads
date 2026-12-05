const positions = () => Object.fromEntries([1, 2, 3, 4, 5].map(role => [role, { games: 0, phases: [0, 0, 0] }]));
const bucket = () => ({ drafts: 0, unknownPicks: 0, positions: positions() });

// Pick phases are observed runs of picks between bans, not a fixed ordinal or
// Radiant/Dire assignment. This supports historical CM schedules as well.
export function orderedDraftPhases(draft) {
  if (!Array.isArray(draft) || !draft.length || draft.some(row => ![0, 1].includes(row.side)
    || ![0, 1, false, true].includes(row.isPick) || !Number.isInteger(row.draftOrder) || row.draftOrder < 0
    || !Number.isSafeInteger(row.heroId) || row.heroId <= 0)) return null;
  const ordered = [...draft].sort((a, b) => a.draftOrder - b.draftOrder);
  if (new Set(ordered.map(row => row.heroId)).size !== ordered.length
    || ordered.some((row, i) => row.draftOrder !== ordered[0].draftOrder + i)
    || ordered[0].isPick || !ordered.at(-1).isPick
    || [0, 1].some(side => ordered.filter(row => row.side === side && row.isPick).length !== 5)) return null;
  const picks = [], sides = [];
  let phase = -1, picking = false;
  for (const row of ordered) {
    if (row.isPick) {
      if (!picking) { phase++; sides.push(new Set()); }
      sides[phase].add(row.side);
      picks.push({ ...row, phase });
    }
    picking = Boolean(row.isPick);
  }
  return sides.length === 3 && sides.every(side => side.size === 2) ? { picks, firstSide: picks[0].side } : null;
}

// Positions describe the selected lineup today. We do not infer historical
// positions from farm, hero stereotypes, Steam player slots, or roster order.
export function buildDraftPositionPhases(history, lineup) {
  const selected = new Set(lineup.map(player => player.id));
  const roles = new Map(lineup.filter(player => Number.isInteger(player.role) && player.role >= 1 && player.role <= 5)
    .map(player => [player.id, player.role]));
  const result = { basis: 'selected_lineup', games: 0, excludedDrafts: 0, first: bucket(), second: bucket() };
  for (const match of history.raw) {
    const sides = [match.rad, match.dire].map((teamId, side) => ({ teamId, side,
      members: match.players.filter(player => player.TeamId === teamId && selected.has(player.PlayerId)) }));
    const eligible = sides.filter(team => new Set(team.members.map(player => player.PlayerId)).size >= 3);
    if (!eligible.length) continue;
    const draft = orderedDraftPhases(match.draft);
    for (const team of eligible) {
      result.games++;
      if (!draft) { result.excludedDrafts++; continue; }
      const order = result[team.side === draft.firstSide ? 'first' : 'second'];
      order.drafts++;
      const counted = new Set();
      for (const pick of draft.picks.filter(row => row.side === team.side)) {
        const owners = match.players.filter(player => player.TeamId === team.teamId && player.HeroId === pick.heroId);
        const role = owners.length === 1 ? roles.get(owners[0].PlayerId) : null;
        if (!role || counted.has(role)) { order.unknownPicks++; continue; }
        counted.add(role);
        order.positions[role].games++;
        order.positions[role].phases[pick.phase]++;
      }
    }
  }
  return result;
}
