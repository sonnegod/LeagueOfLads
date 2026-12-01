import { sequenceFor } from './draftModel.js';
import { predictTeamPicks } from './draftTendencies.js';
import { draftTargetSection } from './draftPlan.js';

const id = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const phaseNames = ['early', 'middle', 'late'];

export function inferDraftSide(match, data, config) {
  const ourId = id(data.teams[config.ourTeam]?.teamId), enemyId = id(data.teams[config.opponentTeam]?.teamId);
  const rad = id(match.RadiantTeamId), dire = id(match.DireTeamId);
  const radiant = ourId && rad === ourId && (!enemyId || !dire || dire === enemyId);
  const dark = ourId && dire === ourId && (!enemyId || !rad || rad === enemyId);
  if (Boolean(radiant) !== Boolean(dark)) return radiant ? 'radiant' : 'dire';
  const own = new Set(config.lineups.our.map(p => p.id)), enemy = new Set(config.lineups.opponent.map(p => p.id));
  const scores = [0, 0], ownScores = [0, 0], players = match.Players || [];
  for (const p of players) {
    const team = Number(p.team), player = id(p.account_id);
    if (![0, 1].includes(team) || !player) continue;
    if (own.has(player)) { scores[team]++; ownScores[team]++; }
    if (enemy.has(player)) scores[1 - team]++;
  }
  const side = scores[0] > scores[1] ? 0 : 1;
  return ownScores[side] >= 3 && Math.abs(scores[0] - scores[1]) >= 3 ? side === 0 ? 'radiant' : 'dire' : null;
}

// These are observed sets, not an invented global action timeline. Player hero
// selections supplement a feed that has no picks array, without assigning order.
export function observedGameDraft(match, ourSide) {
  if (!match || !['radiant', 'dire'].includes(ourSide)) return [];
  const rows = [], used = new Set();
  for (const [physical, prefix, team] of [['radiant', 'Radiant', 0], ['dire', 'Dire', 1]]) {
    for (const type of ['ban', 'pick']) {
      const supplied = match[`${prefix}${type === 'pick' ? 'Picks' : 'Bans'}`] || [];
      const picks = type === 'pick' && !supplied.length
        ? (match.Players || []).filter(p => Number(p.team) === team).map(p => ({ hero_id: p.hero_id })) : supplied;
      for (const pick of picks) {
        const heroId = id(pick.hero_id ?? pick.heroId);
        if (!heroId || used.has(heroId)) continue;
        used.add(heroId);
        const side = physical === ourSide ? 'our' : 'opponent';
        const player = type === 'pick' ? (match.Players || []).find(p => Number(p.team) === team && id(p.hero_id) === heroId) : null;
        rows.push({ heroId, side, type, playerId: id(player?.account_id), fromPlayers: type === 'pick' && !supplied.length });
      }
    }
  }
  return rows;
}

export function gameDraftPhase(board, config) {
  const sequence = sequenceFor(config), counts = rows => rows.reduce((all, r) => {
    all[`${r.side}-${r.type}`] = (all[`${r.side}-${r.type}`] || 0) + 1; return all;
  }, {});
  const seen = counts(board), expected = counts(sequence.slice(0, board.length));
  if (board.length > sequence.length || [...new Set([...Object.keys(seen), ...Object.keys(expected)])].some(key => seen[key] !== expected[key])) return null;
  if (board.length === sequence.length) return { complete: true, phase: null, action: null };
  let pick = 0, ban = 0, type;
  for (let i = 0; i <= board.length; i++) {
    const step = sequence[i];
    if (type !== step.type) { if (step.type === 'pick') pick++; else ban++; type = step.type; }
  }
  const action = sequence[board.length], phase = action.type === 'pick' ? pick : ban;
  return { complete: false, phase: phaseNames[phase - 1] || null, number: phase, action };
}

function matchupEvidence(data, heroId, againstId) {
  const row = data.matchups?.[`${heroId}:${againstId}`];
  const retained = row?.effectiveGames ?? row?.games ?? 0;
  const wins = row?.effectiveWins ?? row?.wins ?? 0;
  if (retained < 5 || !Number.isFinite(wins)) return null;
  const base = data.heroRates?.[heroId], baseGames = base?.effectiveGames ?? base?.games ?? 0;
  const baseline = ((base?.effectiveWins ?? base?.wins ?? 0) + 10) / (baseGames + 20);
  const adjusted = (wins + 10 * baseline) / (retained + 10);
  if (adjusted - baseline < .04) return null;
  return { againstId, games: row.games || 0, wins: row.wins || 0, retained, adjusted, lift: adjusted - baseline };
}

export function gameDraftInsights(data, config, plan, observed) {
  const used = new Map(observed.map(row => [row.heroId, row]));
  const predictions = predictTeamPicks(data, config, observed, 'opponent', { limit: 12 });
  const ours = observed.filter(row => row.side === 'our' && row.type === 'pick');
  const enemies = observed.filter(row => row.side === 'opponent' && row.type === 'pick');
  const profile = data.teamDraftProfiles?.opponent;
  const enemyFull = enemies.length >= 5, ownFull = ours.length >= 5;
  const banTargets = enemyFull ? [] : (plan?.targets || []).filter(t => t.kind === 'ban' && !used.has(t.heroId));
  const enemyOptions = new Map(predictions.map(row => [row.heroId, row]));
  for (const row of banTargets) if (!enemyOptions.has(row.heroId)) enemyOptions.set(row.heroId, { heroId: row.heroId, playerId: row.playerId, reasons: [] });
  const threats = [...enemyOptions.values()].flatMap(row => {
    const counters = ours.map(p => matchupEvidence(data, row.heroId, p.heroId)).filter(Boolean).sort((a, b) => b.lift - a.lift);
    return counters.length ? [{ ...row, matchup: counters[0], planned: banTargets.some(t => t.heroId === row.heroId) }] : [];
  }).sort((a, b) => b.matchup.lift - a.matchup.lift).slice(0, 4);
  const phaseHabits = Object.entries(enemyFull ? {} : profile?.heroes || {}).flatMap(([heroId, row]) => {
    if (used.has(Number(heroId))) return [];
    return Object.entries(row.phases || {}).filter(([, games]) => games >= 2).map(([phase, games]) =>
      ({ heroId: Number(heroId), phase: Number(phase), games, drafts: profile.phaseGames?.[phase] || 0, total: row.picks }));
  }).sort((a, b) => b.games - a.games || a.heroId - b.heroId).slice(0, 5);
  const ourOptions = new Map(predictTeamPicks(data, config, observed, 'our', { limit: 12 }).map(row => [row.heroId, row]));
  for (const row of plan?.targets || []) if (!ownFull && row.kind !== 'ban' && !used.has(row.heroId) && !ourOptions.has(row.heroId)) ourOptions.set(row.heroId, row);
  const responses = [...ourOptions.values()].flatMap(row => {
    const counters = enemies.map(p => matchupEvidence(data, row.heroId, p.heroId)).filter(Boolean).sort((a, b) => b.lift - a.lift);
    return counters.length ? [{ ...row, matchup: counters[0] }] : [];
  }).sort((a, b) => b.matchup.lift - a.matchup.lift).slice(0, 4);
  const targets = (plan?.targets || []).map(row => ({ ...row, section: draftTargetSection(row), taken: used.get(row.heroId) || null }));
  return { predictions: predictions.slice(0, 5), phaseHabits, threats, responses, targets };
}
