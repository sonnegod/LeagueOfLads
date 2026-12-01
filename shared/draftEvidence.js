// Evidence strength is an explainable index, never a calibrated win probability.
export const DRAFT_EVIDENCE_VERSION = 1;
const nonnegative = value => Number.isFinite(value) ? Math.max(0, value) : 0;
const bounded = value => Math.max(0, Math.min(100, value));
export const evidenceLabel = score => score >= 70 ? 'High' : score >= 40 ? 'Medium' : score > 0 ? 'Low' : 'Unknown';

export function heroEvidenceStrength(league = {}, practice = {}, { publicFresh = false, stale = false } = {}) {
  const leagueGames = nonnegative(league.games);
  const retainedLeague = nonnegative(league.effectiveGames ?? leagueGames);
  const publicGames = nonnegative(practice.games);
  const retainedPublic = publicFresh ? nonnegative(practice.weightedGames) : 0;
  const currentPatchGames = nonnegative(league.currentGames);
  const samples = retainedLeague + .35 * retainedPublic;
  let score = Math.round(100 * (1 - Math.exp(-samples / 12)));
  // Public practice supplies useful evidence, but does not establish league
  // performance by itself. A handful of league games cannot produce High.
  if (retainedLeague === 0) score = Math.min(score, 39);
  else if (retainedLeague < 10) score = Math.min(score, 69);
  if (stale) score = Math.min(score, 39);
  const warnings = [];
  if (!leagueGames) warnings.push('No league history for this hero.');
  else if (retainedLeague < Math.min(5, leagueGames * .25)) warnings.push('Much of the league outcome evidence was discounted for age or patch changes.');
  if (publicGames && !publicFresh) warnings.push('Public practice is stale and is excluded from performance evidence.');
  if (stale) warnings.push('The scouting snapshot is overdue for refresh.');
  return { version: DRAFT_EVIDENCE_VERSION, score, label: evidenceLabel(score), leagueGames,
    retainedLeague, publicGames, retainedPublic, currentPatchGames,
    practiceGames: nonnegative(league.practiceGames ?? leagueGames),
    lastLeagueAt: league.lastPlayedAt || null, lastPublicAt: practice.lastPlayedAt || null,
    warnings };
}

export function combineEvidence(evidence, { expected = evidence.length, stale = false } = {}) {
  const scores = evidence.map(row => nonnegative(row.score));
  while (scores.length < expected) scores.push(0);
  const known = scores.filter(score => score > 0).length;
  // A strong player must not hide an unsupported teammate or hero assignment.
  let score = scores.length ? Math.round(.65 * scores.reduce((a, b) => a + b, 0) / scores.length + .35 * Math.min(...scores)) : 0;
  if (known < expected) score = Math.min(score, 39);
  if (stale) score = Math.min(score, 39);
  return { version: DRAFT_EVIDENCE_VERSION, score: bounded(score), label: evidenceLabel(score),
    known, expected, weakest: scores.length ? Math.min(...scores) : 0 };
}

export function rosterEvidence(data, config, side) {
  const players = config.lineups[side].map(player => {
    const row = data.players[player.id] || {};
    const publicHistory = (row.publicHeroes || []).reduce((total, hero) => ({ games: total.games + nonnegative(hero.games),
      weightedGames: total.weightedGames + nonnegative(hero.weightedGames) }), { games: 0, weightedGames: 0 });
    const evidence = heroEvidenceStrength(row, publicHistory, { publicFresh: row.publicFresh, stale: data.analytics?.stale });
    return { playerId: player.id, name: row.name || `Player ${player.id}`, role: player.role, ...evidence };
  });
  const overall = combineEvidence(players, { expected: 5, stale: data.analytics?.stale });
  const together = nonnegative(data.intelligence?.[side]?.chemistry?.exact?.games);
  const chemistry = Math.round(100 * (1 - Math.exp(-together / 8)));
  let score = Math.round(.8 * overall.score + .2 * chemistry);
  if (together < 3) score = Math.min(score, 69);
  if (overall.known < 5 || data.analytics?.stale) score = Math.min(score, 39);
  return { ...overall, score, label: evidenceLabel(score), players, together,
    reasons: [`History supports ${overall.known}/5 players.`, `${together} recorded games with this exact five.`,
      'Current positions guide assignments; historical farm positions have not been verified.'] };
}
