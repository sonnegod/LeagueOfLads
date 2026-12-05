// Ban scouting for a selected roster: what it opens with, and which of the other
// lineup's heroes it is likely to remove. Replays of league drafts showed bans
// follow the other side's player pools and the league's current bans much more
// than a team's own ban history, so targets come from the other lineup's pools.
// Everything returned is a count the panel can show; nothing is a probability.
const DAY = 86400000;
const LEAGUE_WINDOW_DAYS = 45;
const POOL_WINDOW_DAYS = 180;
const MIN_PATCH_DRAFTS = 15;

const time = match => Date.parse(match.kickoff || match.date);
const validRow = row => [0, 1].includes(row.side) && [0, 1, false, true].includes(row.isPick)
  && Number.isSafeInteger(row.heroId) && row.heroId > 0;

// Bans before the first pick, when the draft order is complete enough to tell.
function openingBans(draft) {
  if (!draft.every(row => Number.isInteger(row.draftOrder)) || new Set(draft.map(row => row.draftOrder)).size !== draft.length) return null;
  const opening = [];
  for (const row of [...draft].sort((a, b) => a.draftOrder - b.draftOrder)) {
    if (row.isPick) break;
    opening.push(row);
  }
  return opening;
}

const lastMajor = (patches = [], asOf) => patches.filter(p => p.major && Date.parse(p.startsAt) <= asOf)
  .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)).at(-1) || null;

// League-wide picks and bans: the last 45 days, starting at a major patch inside that window once the
// patch has enough drafts. An older patch is not a reason to use months of stale drafts.
export function buildLeagueWindow(history, asOf) {
  const cutoff = Date.parse(asOf);
  const patch = lastMajor(history.meta?.patches, cutoff);
  const patchStart = patch ? Date.parse(patch.startsAt) : null;
  const withBans = history.raw.filter(match => time(match) < cutoff && (match.draft || []).some(row => validRow(row) && !row.isPick));
  const recent = withBans.filter(match => time(match) >= cutoff - LEAGUE_WINDOW_DAYS * DAY);
  const sincePatch = patchStart === null ? [] : recent.filter(match => time(match) >= patchStart);
  const usePatch = sincePatch.length >= MIN_PATCH_DRAFTS && sincePatch.length < recent.length;
  const drafts = usePatch ? sincePatch : recent;
  const picks = {}, bans = {};
  for (const match of drafts) for (const row of match.draft.filter(validRow)) {
    const counts = row.isPick ? picks : bans;
    counts[row.heroId] = (counts[row.heroId] || 0) + 1;
  }
  return { drafts: drafts.length, window: usePatch ? 'patch' : 'recent', patch: patch?.key || null, days: LEAGUE_WINDOW_DAYS,
    patchStartsAt: patch?.startsAt || null,
    // Worth calling out play since the patch only while the patch is still new.
    patchIsRecent: patchStart !== null && cutoff - patchStart < 60 * DAY, picks, bans };
}

export function buildBanScouting({ history, banning, against, players = {}, asOf, league = buildLeagueWindow(history, asOf) }) {
  const cutoff = Date.parse(asOf);
  const selected = new Set(banning.map(p => p.id)), opposing = new Set(against.map(p => p.id));
  const patchStart = league.patchStartsAt ? Date.parse(league.patchStartsAt) : null;
  const raw = history.raw.filter(match => time(match) < cutoff);
  const leagueBanRate = heroId => league.drafts ? (league.bans[heroId] || 0) / league.drafts : 0;

  // The roster's own drafts: games with at least three selected players together, under any team ID.
  let drafts = 0, openingDrafts = 0, facedDrafts = 0;
  const opening = new Map(), rosterBans = new Map(), facedBans = new Map();
  for (const match of raw) {
    const draft = (match.draft || []).filter(validRow);
    if (!draft.some(row => !row.isPick)) continue;
    const sides = [match.rad, match.dire].map((teamId, side) => ({ side,
      own: new Set(match.players.filter(p => p.TeamId === teamId && selected.has(p.PlayerId)).map(p => p.PlayerId)).size,
      other: new Set(match.players.filter(p => p.TeamId !== teamId && opposing.has(p.PlayerId)).map(p => p.PlayerId)).size }));
    const team = sides.find(s => s.own >= 3);
    if (!team) continue;
    drafts++;
    const bans = draft.filter(row => row.side === team.side && !row.isPick);
    for (const row of bans) rosterBans.set(row.heroId, (rosterBans.get(row.heroId) || 0) + 1);
    if (team.other >= 3) {
      facedDrafts++;
      for (const row of bans) facedBans.set(row.heroId, (facedBans.get(row.heroId) || 0) + 1);
    }
    const first = openingBans(draft);
    if (first) {
      openingDrafts++;
      for (const row of first.filter(row => row.side === team.side)) opening.set(row.heroId, (opening.get(row.heroId) || 0) + 1);
    }
  }

  // Candidate targets: heroes each opposing player has recently played in league games or pubs.
  const poolFrom = cutoff - POOL_WINDOW_DAYS * DAY;
  const pools = new Map(against.map(p => [p.id, new Map()]));
  for (const match of raw) {
    const at = time(match);
    if (at < poolFrom) continue;
    for (const row of match.players) {
      const pool = pools.get(row.PlayerId);
      if (!pool) continue;
      const hero = pool.get(row.HeroId) || { league: 0, sincePatch: 0 };
      hero.league++;
      if (patchStart !== null && at >= patchStart) hero.sincePatch++;
      pool.set(row.HeroId, hero);
    }
  }
  const targets = new Map();
  for (const { id } of against) {
    const pool = pools.get(id), publicHeroes = players[id]?.recentPublicHeroes || [];
    for (const row of publicHeroes) {
      const hero = pool.get(row.id) || { league: 0, sincePatch: 0 };
      pool.set(row.id, { ...hero, public: row.games });
    }
    const leagueTotal = [...pool.values()].reduce((n, h) => n + h.league, 0);
    const publicTotal = publicHeroes.reduce((n, h) => n + h.games, 0);
    for (const [heroId, hero] of pool) {
      const publicGames = hero.public || 0;
      if (hero.league < 2 && publicGames < 3) continue;
      // Share of this player's recent play on the hero; pubs count half as much as league games.
      const comfort = (hero.league + publicGames / 2) / Math.max(1, leagueTotal + publicTotal / 2);
      const faced = facedBans.get(heroId) || 0;
      const row = { heroId, playerId: id, leagueGames: hero.league, sincePatchGames: hero.sincePatch, publicGames,
        comfort, leagueBanRate: leagueBanRate(heroId),
        rosterBans: rosterBans.get(heroId) || 0, facedBans: faced,
        // Order only: league ban rate, how central the hero is to the player, and bans already aimed at these players
        // (shrunk by four drafts, so one or two meetings cannot outweigh the rest).
        order: leagueBanRate(heroId) + comfort + faced / (facedDrafts + 4) };
      const existing = targets.get(heroId);
      if (!existing || row.order > existing.order) targets.set(heroId, row);
    }
  }

  return {
    drafts, openingDrafts, facedDrafts,
    league: { drafts: league.drafts, window: league.window, patch: league.patch, days: league.days, patchIsRecent: league.patchIsRecent },
    opening: [...opening].map(([heroId, bans]) => ({ heroId, bans })).filter(row => row.bans >= 2)
      .sort((a, b) => b.bans - a.bans || a.heroId - b.heroId).slice(0, 6),
    targets: [...targets.values()].sort((a, b) => b.order - a.order || a.heroId - b.heroId).slice(0, 8)
      .map(({ order, ...row }) => row),
  };
}
