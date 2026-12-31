export function rosterDisplayMembers(roster) {
  const order=roster.SlotOrder||[0,1,2,3,4];
  const members=[...roster.players,...(roster.pendingSlots||[]).map(slot=>({...slot,pending:true}))];
  return members.sort((a,b)=>order.indexOf(a.Slot)-order.indexOf(b.Slot));
}

export function teamRosterGroups(roster, players) {
  if (!roster) return { members: players, standIns: [] };
  const members = rosterDisplayMembers(roster);
  if (roster.Source === 'match_lineup') return { members, standIns: [] };

  const remaining = new Map(players.map(player => [String(player.PlayerId), player]));
  const starters = members.map(member => {
    if (member.pending) return member;
    const id = String(member.PlayerId);
    const stats = remaining.get(id);
    remaining.delete(id);
    return { GamesPlayed: 0, ...stats, ...member };
  });
  return { members: starters, standIns: [...remaining.values()] };
}
