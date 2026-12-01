import { metaWeight } from './metaPolicy.js';
import { supportedAssignments } from './draftAssignments.js';
import { heroEvidenceStrength } from './draftEvidence.js';

export const DRAFT_TENDENCY_VERSION = 'team-picks-v1';
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const count = x => Number.isFinite(x) ? Math.max(0, x) : 0;

// Selected players carry their history across team IDs. Only matches with at
// least three members contribute team habits; stand-ins' heroes are not copied
// into the selected players' pool. Unknown draft order stays unknown.
export function buildTeamDraftProfile(history, ids, meta, mode = 'adaptive') {
  const selected = new Set(ids), heroes = {}, stages = {}, phaseGames = {};
  let games = 0, total = 0;
  for (const m of history.raw) for (const teamId of [m.rad, m.dire]) {
    const members = m.players.filter(p => p.TeamId === teamId && selected.has(p.PlayerId));
    if (members.length < 3) continue;
    games++;
    const side = teamId === m.rad ? 0 : 1;
    const picks = m.draft.filter(p => p.side === side && p.isPick);
    const ordered = picks.length === 5 && picks.every(p => Number.isInteger(p.draftOrder))
      && new Set(picks.map(p => p.draftOrder)).size === 5;
    const sorted = ordered ? [...picks].sort((a, b) => a.draftOrder - b.draftOrder) : [];
    const draft = m.draft;
    const phaseByHero = new Map();
    // Only complete, ordered Captain's Mode drafts establish actual pick phases.
    // Five hero lineups and pick ordinals alone do not establish a second phase.
    if (ordered && draft.some(p => !p.isPick) && draft.filter(p => p.isPick && p.side !== side).length === 5
      && draft.every(p => Number.isInteger(p.draftOrder)) && new Set(draft.map(p => p.draftOrder)).size === draft.length
      && Math.max(...draft.map(p => p.draftOrder)) - Math.min(...draft.map(p => p.draftOrder)) === draft.length - 1) {
      let phase = 0, picking = false;
      for (const row of [...draft].sort((a, b) => a.draftOrder - b.draftOrder)) {
        if (row.isPick) { if (!picking) phase++; if (row.side === side) phaseByHero.set(row.heroId, phase); }
        picking = Boolean(row.isPick);
      }
      for (const phase of new Set(phaseByHero.values())) phaseGames[phase] = (phaseGames[phase] || 0) + 1;
    }
    for (const p of members) {
      const date = m.kickoff || m.date;
      const weight = metaWeight(meta, { date, precise: date.length > 10, heroes: [p.HeroId], mode }).practice * members.length / 5;
      const row = heroes[p.HeroId] ||= { picks: 0, weight: 0, stages: {}, phases: {} };
      row.picks++; row.weight += weight; total += weight;
      const ordinal = sorted.findIndex(r => r.heroId === p.HeroId) + 1;
      if (ordinal) { row.stages[ordinal] = (row.stages[ordinal] || 0) + weight; stages[ordinal] = (stages[ordinal] || 0) + weight; }
      const phase = phaseByHero.get(p.HeroId);
      if (phase) row.phases[phase] = (row.phases[phase] || 0) + 1;
    }
  }
  return { version: DRAFT_TENDENCY_VERSION, games, total, stages, phaseGames, heroes };
}

function canAssign(picks, lineup, profiles) {
  const graph = Object.fromEntries(picks.map(p => [p.heroId, lineup.filter(player => {
    const roles = profiles[p.heroId]?.roles || [];
    return (!p.playerId || p.playerId === player.id) && (!player.role || !roles.length || roles.includes(player.role));
  }).map(p => p.id)]));
  return supportedAssignments(graph) === picks.length;
}

function publicResidual(player, heroId, global) {
  if (!player.publicFresh) return 0;
  const own = player.publicHeroes.find(h => h.id === heroId);
  if (!own) return 0;
  const baseline = h => global?.[h.id]?.winRate ?? h.baseline ?? .5;
  const other = player.publicHeroes.filter(h => h.id !== heroId);
  const otherGames = other.reduce((n, h) => n + count(h.weightedGames), 0);
  const otherExcess = other.reduce((n, h) => n + count(h.weightedWins) - baseline(h) * count(h.weightedGames), 0) / (otherGames + 20);
  return clamp((count(own.weightedWins) - baseline(own) * count(own.weightedGames)) / (count(own.weightedGames) + 12) - otherExcess, -.15, .15);
}

// Predict choices, not wins. Global popularity is a smoothing prior; it is not
// multiplied into observed pick rates a second time. Output weights are relative
// rankings among observed/assignable heroes, not calibrated pick probabilities.
export function predictTeamPicks(data, config, board, side, { useGlobal = true, limit = 8 } = {}) {
  const lineup = config.lineups[side], profile = data.teamDraftProfiles?.[side];
  const own = board.filter(p => p.side === side && p.type === 'pick');
  if (own.length >= 5) return [];
  const used = new Set(board.map(p => p.heroId));
  const global = useGlobal && data.globalMeta?.usable ? data.globalMeta.heroes : null;
  const eligibility = data.globalMeta?.usable ? data.globalMeta.heroes : null;
  const leagueTotal = Object.values(data.heroRates || {}).reduce((n, h) => n + count(h.practiceGames ?? h.games), 0);
  const universe = data.heroes.filter(h => !used.has(h.id));
  const ordinal = own.length + 1;
  const unconstrained = own.every(p => !p.playerId) && lineup.every(p => !p.role);
  const rows = universe.flatMap(hero => {
    if (eligibility?.[hero.id]?.cmEnabled === false) return [];
    const globalHero = global?.[hero.id]?.pickShare > 0 ? global[hero.id] : null;
    const prior = globalHero?.pickShare ?? (count(data.heroRates?.[hero.id]?.practiceGames ?? data.heroRates?.[hero.id]?.games) + 1) / (leagueTotal + Math.max(1, data.heroes.length));
    const teamShare = ((profile?.heroes[hero.id]?.weight || 0) + 12 * prior) / ((profile?.total || 0) + 12);
    const stageShare = ((profile?.heroes[hero.id]?.stages[ordinal] || 0) + 8 * teamShare) / ((profile?.stages[ordinal] || 0) + 8);
    let best = null;
    for (const slot of lineup) {
      const player = data.players[slot.id]; if (!player) continue;
      const league = player.heroes.find(h => h.id === hero.id), pub = player.publicHeroes.find(h => h.id === hero.id);
      const practice = count(league?.practiceGames ?? league?.games), pubPractice = count(pub?.practiceGames ?? pub?.games);
      if (!practice && !pubPractice) continue;
      if (!unconstrained && !canAssign([...own, { heroId: hero.id, playerId: slot.id }], lineup, data.heroProfiles || {})) continue;
      const leagueGames = player.heroes.reduce((n, h) => n + count(h.practiceGames ?? h.games), 0);
      const publicGames = player.publicHeroes.reduce((n, h) => n + count(h.recentPracticeGames ?? h.practiceGames ?? h.games), 0);
      const publicHeroGames = count(pub?.recentPracticeGames ?? pub?.practiceGames ?? pub?.games);
      const leagueShare = (practice + 8 * prior) / (leagueGames + 8);
      const publicShare = (publicHeroGames + 12 * prior) / (publicGames + 12);
      const wl = .55 * leagueGames / (leagueGames + 10), wp = (player.publicFresh ? .35 : .12) * publicGames / (publicGames + 12);
      const wt = .35 * (profile?.total || 0) / ((profile?.total || 0) + 12);
      const residual = publicResidual(player, hero.id, global);
      const metaAdjustment = globalHero ? clamp(globalHero.winRate - .5, -.1, .1) : 0;
      const weight = (.1 * prior + wl * leagueShare + wp * publicShare + wt * stageShare) / (.1 + wl + wp + wt)
        * Math.exp(.5 * residual + .5 * metaAdjustment);
      const evidence = heroEvidenceStrength(league, pub, { publicFresh: player.publicFresh, stale: data.analytics?.stale });
      if (!best || weight > best.weight) best = { heroId: hero.id, playerId: slot.id, role: slot.role, weight, evidence,
        frequency: profile?.heroes[hero.id]?.weight || lineup.reduce((n, p) => n + count(data.players[p.id]?.heroes.find(h => h.id === hero.id)?.practiceGames), 0),
        signals: { prior, leagueShare, publicShare, stageShare, publicAffinity: publicShare / Math.max(prior, .000001),
          publicGames: publicHeroGames, practice, publicResidual: residual, metaAdjustment,
          globalWinRate: globalHero?.winRate ?? null, usedGlobal: Boolean(globalHero), ordinal },
        reasons: [`${practice.toFixed(1)} retained league practice games for the likely player.`,
          `${publicHeroGames.toFixed(1)} retained recent public practice games${player.publicFresh ? '' : '; collection is stale and receives less preference weight'}.`,
          `${profile?.games || 0} earlier games with at least three selected roster members support team habits.`,
          globalHero ? 'Global popularity supplies the prior; global win rate adds a small bounded adjustment.' : 'No usable global hero sample at this cutoff; league popularity supplies the prior.'] };
    }
    return best ? [best] : [];
  }).sort((a, b) => b.weight - a.weight || a.heroId - b.heroId);
  const total = rows.reduce((n, r) => n + r.weight, 0);
  return rows.slice(0, limit).map(row => ({ ...row, score: total ? Math.round(100 * row.weight / total) : 0 }));
}
