// Pure helpers that turn the draft context into the counts the page shows.
// Everything here is an observation (games, drafts, bans); nothing is a prediction.

export const SIDES = ['our', 'opponent'];
export const otherSide = side => side === 'our' ? 'opponent' : 'our';
export const teamOf = (data, config, side) => data.teams[side === 'our' ? config.ourTeam : config.opponentTeam];

// Every hero one player has shown, with each count kept separate.
export function playerHeroes(data, playerId) {
  const player = data.players[playerId];
  if (!player) return [];
  const rows = new Map();
  const row = id => {
    if (!rows.has(id)) rows.set(id, { heroId: id, season: 0, seasonWins: 0, league: 0, leagueWins: 0, career: 0, careerWins: 0, careerLast: null, sincePatch: 0, pubs: 0, pubs180: 0, confirmed: false });
    return rows.get(id);
  };
  for (const hero of player.seasonComfort?.heroes || []) Object.assign(row(hero.id), { season: hero.games, seasonWins: hero.wins });
  for (const hero of player.heroes || []) Object.assign(row(hero.id), { league: hero.games, leagueWins: hero.wins });
  for (const hero of player.careerHeroes || []) Object.assign(row(hero.id), { career: hero.games, careerWins: hero.wins, careerLast: hero.lastPlayedAt });
  for (const [id, games] of Object.entries(player.sincePatchHeroes || {})) row(Number(id)).sincePatch = games;
  for (const hero of player.recentPublicHeroes || []) row(hero.id).pubs = hero.games;
  for (const hero of player.publicHeroes || []) row(hero.id).pubs180 = hero.games;
  for (const id of player.confirmedHeroes || []) row(id).confirmed = true;
  const excluded = new Set(player.excludedHeroes || []);
  // Order for convenience only: captain-confirmed, recent league play, this season, recent pubs, older league play.
  return [...rows.values()].filter(r => !excluded.has(r.heroId))
    .map(r => ({ ...r, order: (r.confirmed ? 100 : 0) + 2 * r.sincePatch + r.season + r.pubs / 2 + r.league / 10 }))
    .sort((a, b) => b.order - a.order || a.heroId - b.heroId);
}

// "6 league · 2 since 7.42 · 9 pubs": the counts behind a hero, in words.
export function heroCaption(row, league, { season = false } = {}) {
  const parts = [];
  if (row.confirmed && !row.league && !row.pubs) parts.push('Captain confirmed');
  const games = season ? row.season : row.league;
  if (games) parts.push(`${games} league`);
  if (league?.patchIsRecent && league.patch && (games || row.sincePatch)) parts.push(`${row.sincePatch} since ${league.patch}`);
  if (row.pubs) parts.push(`${row.pubs} pubs`);
  return parts.join(' · ') || 'No recent games';
}

// When the player in each position usually gets their hero, from the position-by-phase table.
// A team makes 1 pick in phase 1, 3 in phase 2 and 1 in phase 3, so "usually phase 2" says nothing.
// Instead each team gets one early pick (the position with the highest share of its picks in phase 1)
// and one late pick (highest share in phase 3). A position at least 85% in phase 2 is a middle pick.
const MIN_GAMES = 5, MIN_PHASE_PICKS = 2;
export function phaseBaseline(positions) {
  const totals = [0, 0, 0];
  for (const row of Object.values(positions || {})) row?.phases?.forEach((n, i) => { totals[i] += n || 0; });
  const sum = totals.reduce((a, b) => a + b, 0);
  return sum ? totals.map(n => n / sum) : [0.2, 0.6, 0.2];
}
// positions: { [role]: { phases: [p1, p2, p3] } } -> { [role]: { kind, phase } }
export function phaseTags(positions) {
  const rows = [1, 2, 3, 4, 5].map(role => { const counts = positions?.[role]?.phases || [0, 0, 0]; return { role, counts, games: counts.reduce((a, b) => a + (b || 0), 0) }; })
    .filter(r => r.games >= MIN_GAMES);
  const share = (r, i) => r.counts[i] / r.games;
  const best = (i, skip = null) => rows.filter(r => r.role !== skip && r.counts[i] >= MIN_PHASE_PICKS)
    .sort((a, b) => share(b, i) - share(a, i) || b.counts[i] - a.counts[i] || a.role - b.role)[0];
  let early = best(0), late = best(2);
  // One player leads both: they keep the phase they lead more strongly, the runner-up takes the other.
  if (early && late && early.role === late.role) {
    if (share(early, 0) >= share(early, 2)) late = best(2, early.role); else early = best(0, late.role);
  }
  const tags = {};
  if (early) tags[early.role] = { kind: 'early', phase: 1 };
  if (late) tags[late.role] = { kind: 'late', phase: 3 };
  for (const r of rows) if (!tags[r.role] && share(r, 1) >= 0.85) tags[r.role] = { kind: 'middle', phase: 2 };
  return tags;
}
// Both pick orders added together.
export function combinedPositions(phases) {
  const positions = {};
  for (const key of ['first', 'second']) for (const [role, row] of Object.entries(phases?.[key]?.positions || {})) {
    const sum = positions[role] ||= { phases: [0, 0, 0] };
    row.phases.forEach((n, i) => { sum.phases[i] += n || 0; });
  }
  return positions;
}
export function pickTiming(phases, role) {
  if (!phases || !role) return null;
  const positions = combinedPositions(phases), counts = positions[role]?.phases || [0, 0, 0];
  const games = counts.reduce((a, b) => a + b, 0);
  if (!games) return null;
  const lean = phaseTags(positions)[role] || null;
  return { games, counts, lean, phase: lean?.phase ?? null, strong: Boolean(lean) };
}
// One wording for every case: a label, then "Phase X n/total (pct)" for the phase(s) behind it.
export const TIMING_LABELS = { early: 'Early pick', late: 'Late pick', middle: 'Middle pick', varies: 'Varies', none: 'No data' };
export function timingSummary(timing) {
  if (!timing) return { kind: 'none', label: TIMING_LABELS.none, detail: 'No ordered drafts yet' };
  const { counts, games, lean } = timing;
  // Two phases without percentages, as "Phase X n/total", so it stays on one line; the tooltip has the rest.
  const phase = (i, withShare = true) => `Phase ${i + 1} ${counts[i]}/${games}${withShare ? ` (${Math.round(100 * counts[i] / games)}%)` : ''}`;
  // No clear lean: the two phases they are picked in most, most often first.
  const phases = lean ? [lean.phase - 1] : [0, 1, 2].sort((x, y) => counts[y] - counts[x] || x - y).slice(0, 2).filter(i => counts[i]);
  const kind = lean?.kind || 'varies';
  return { kind, label: TIMING_LABELS[kind], detail: phases.map(i => phase(i, phases.length === 1)).join(', ') };
}

// Per hero across a roster's previous drafts: their picks and bans, what the teams that played them
// banned or picked, and the roster's record. Each hero appears at most once per draft. "open" counts
// drafts where the hero was still available to them: not banned by either side, not taken by the opponent.
export function heroDraftRates(drafts, league = null) {
  const rows = new Map();
  const row = id => rows.get(id) || rows.set(id, { heroId: id, picks: 0, pickWins: 0, bans: 0, against: 0, againstWins: 0, opponentPicks: 0, phases: [0, 0, 0] }).get(id);
  for (const draft of drafts) for (const action of draft.actions) {
    const r = row(action.heroId);
    if (action.side === 'selected' && action.isPick) { r.picks++; if (draft.won) r.pickWins++; if (action.phase) r.phases[action.phase - 1]++; }
    else if (action.side === 'selected') r.bans++;
    else if (action.isPick) r.opponentPicks++;
    else { r.against++; if (draft.won) r.againstWins++; }
  }
  return [...rows.values()].filter(r => r.picks || r.bans || r.against).map(r => {
    const known = r.phases.reduce((a, b) => a + b, 0), top = r.phases.indexOf(Math.max(...r.phases));
    const open = drafts.length - r.bans - r.against - r.opponentPicks, againstShare = drafts.length ? r.against / drafts.length : 0;
    const leagueShare = league?.drafts ? (league.bans[r.heroId] || 0) / league.drafts : null;
    return { ...r, open, contested: r.picks + r.bans + r.against, usualPhase: known >= 2 && r.phases[top] / known >= 0.5 ? top + 1 : null,
      // Teams keep taking it away from them: banned against them in 3+ drafts and at least a third of them.
      respected: r.against >= 3 && againstShare >= 1 / 3, leagueShare,
      // Aimed at this roster rather than a ban every team makes: well above the league's own ban rate for the hero.
      targeted: leagueShare !== null && againstShare >= 1.5 * leagueShare && againstShare - leagueShare >= 0.15 };
  });
}

// Which lineup player took each picked hero: known assignments first, then whoever plays it most.
export function assignPicks(data, lineup, picks) {
  const left = new Set(lineup.map(p => p.id)), assigned = new Map();
  for (const pick of picks) if (pick.playerId && left.has(pick.playerId)) { assigned.set(pick.heroId, pick.playerId); left.delete(pick.playerId); }
  for (const pick of picks) {
    if (assigned.has(pick.heroId)) continue;
    let best = null, score = -1;
    for (const slot of lineup.filter(p => left.has(p.id))) {
      const row = playerHeroes(data, slot.id).find(r => r.heroId === pick.heroId);
      const fits = data.heroProfiles?.[pick.heroId]?.roles?.includes(slot.role) ? 5 : 0;
      const value = (row ? row.league + row.pubs / 2 + (row.confirmed ? 50 : 0) : 0) + fits;
      if (value > score) { score = value; best = slot.id; }
    }
    if (best !== null) { assigned.set(pick.heroId, best); left.delete(best); }
  }
  return { assigned, remaining: lineup.filter(p => left.has(p.id)) };
}

// Everything the page knows about one hero across both rosters and the league.
export function heroSummary(data, config, heroId) {
  const players = SIDES.map(side => ({ side, rows: config.lineups[side].flatMap(slot => {
    const row = playerHeroes(data, slot.id).find(r => r.heroId === heroId);
    return row && (row.league || row.pubs || row.pubs180 || row.confirmed) ? [{ slot, row }] : [];
  }) }));
  const rosters = SIDES.map(side => {
    const drafts = data.teamDraftProfiles?.[side]?.previousDrafts || [];
    const hits = drafts.flatMap(draft => draft.actions.filter(a => a.heroId === heroId).map(action => ({ draft, action })));
    return { side, drafts: drafts.length,
      picks: hits.filter(h => h.action.side === 'selected' && h.action.isPick),
      bans: hits.filter(h => h.action.side === 'selected' && !h.action.isPick),
      bannedAgainst: hits.filter(h => h.action.side === 'opponent' && !h.action.isPick), hits };
  });
  const seen = new Set(), recent = [];
  for (const { side, hits } of rosters) for (const hit of hits) {
    if (seen.has(hit.draft.matchId)) continue;
    seen.add(hit.draft.matchId); recent.push({ side, ...hit });
  }
  recent.sort((a, b) => Date.parse(b.draft.date) - Date.parse(a.draft.date));
  const league = data.league ? { picks: data.league.picks[heroId] || 0, bans: data.league.bans[heroId] || 0, drafts: data.league.drafts } : null;
  return { players, rosters, recent: recent.slice(0, 8), league };
}

export const leagueScope = league => !league ? '' : league.window === 'patch'
  ? `${league.drafts} league drafts since ${league.patch}` : `${league.drafts} league drafts in the last ${league.days} days`;

// Opponent heroes still available that this roster picked in a given phase at least twice.
export function phaseHabits(profile, used, limit = 6) {
  return Object.entries(profile?.heroes || {}).flatMap(([heroId, row]) => used.has(Number(heroId)) ? []
    : Object.entries(row.phases || {}).filter(([, games]) => games >= 2).map(([phase, games]) =>
      ({ heroId: Number(heroId), phase: Number(phase), games, drafts: profile.phaseGames?.[phase] || 0 })))
    .sort((a, b) => b.games - a.games || a.phase - b.phase || a.heroId - b.heroId).slice(0, limit);
}
