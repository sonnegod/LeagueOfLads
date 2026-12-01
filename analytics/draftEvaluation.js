import { summarizeDraftHistory } from '../config/draftHistory.js';
import { patchAt } from '../shared/metaPolicy.js';
import { assessDraft, MODEL_VERSION } from '../shared/draftModel.js';
import { createHash } from 'node:crypto';
import { buildTeamDraftProfile, predictTeamPicks, DRAFT_TENDENCY_VERSION } from '../shared/draftTendencies.js';

export const DRAFT_EVALUATION_VERSION = 2;
const day = 86400000;
const format = { actions: ['AP','BP','AP','BP','AP','BP','AP','BP','AP','BP'] };

function roster(match, teamId) {
  return match.players.filter(p => p.TeamId === teamId && p.PlayerId > 0 && p.HeroId > 0);
}

function eligible(match) {
  const a = roster(match, match.rad), b = roster(match, match.dire);
  return [match.rad, match.dire].includes(match.winner) && match.rad !== match.dire
    && a.length === 5 && b.length === 5 && new Set([...a, ...b].map(p => p.PlayerId)).size === 10
    && new Set([...a, ...b].map(p => p.HeroId)).size === 10;
}

function cutoffFor(match) {
  // Date-only history cannot establish order within the day. Exclude the whole
  // match day, even when some of the other games have precise kickoff times.
  const time = Math.min(Date.parse(match.date), match.kickoff ? Date.parse(match.kickoff) : Infinity);
  return Number.isFinite(time) ? new Date(Math.floor(time / day) * day).toISOString() : null;
}

const earlier = (match, cutoff) => Date.parse(match.date) < Date.parse(cutoff)
  && (!match.kickoff || Date.parse(match.kickoff) < Date.parse(cutoff));

function metrics(cases, select) {
  let correct = 0, tied = 0;
  for (const row of cases) {
    const delta = select(row);
    if (Math.abs(delta) < .000001) tied++;
    else if ((delta > 0) === row.radiantWon) correct++;
  }
  const decided = cases.length - tied;
  return { games: cases.length, decided, tied, correct,
    accuracy: decided ? correct / decided : null,
    // A tie earns half a point, so a method cannot improve just by abstaining.
    allGameCredit: cases.length ? (correct + tied * .5) / cases.length : null };
}

function summarize(cases) {
  return { assessment: metrics(cases, r => r.delta), lineup: metrics(cases, r => r.baseline),
    draftOnly: metrics(cases, r => r.draftDelta),
    signals: Object.fromEntries(['comfort', 'heroes', 'matchups', 'pairs'].map(key => [key, metrics(cases, r => r.components[key] || 0)])) };
}

function evaluatePicks(match, history, config, data, meta, evidence) {
  const draft = [...match.draft].sort((a, b) => a.draftOrder - b.draftOrder);
  if (!draft.every(r => Number.isInteger(r.draftOrder) && [0, 1].includes(r.side))
    || new Set(draft.map(r => r.draftOrder)).size !== draft.length || new Set(draft.map(r => r.heroId)).size !== draft.length
    || [0, 1].some(side => {
      const own = draft.filter(r => r.side === side && r.isPick);
      const actual = new Set(roster(match, side === 0 ? match.rad : match.dire).map(p => p.HeroId));
      return own.length !== 5 || own.some(r => !actual.has(r.heroId));
    })) return null;
  const profiles = Object.fromEntries(['our', 'opponent'].map(side => [side, buildTeamDraftProfile(history,
    config.lineups[side].map(p => p.id), meta)]));
  const choices = { ...data, teamDraftProfiles: profiles,
    heroes: Object.keys(history.heroRates).map(Number).map(id => ({ id })) };
  const augmented = evidence ? { ...choices, globalMeta: evidence.globalMeta,
    heroes: [...new Set([...choices.heroes.map(h => h.id), ...Object.keys(evidence.globalMeta.heroes).map(Number),
      ...Object.values(evidence.players).flatMap(p => p.publicHeroes.map(h => h.id))])].map(id => ({ id })),
    players: Object.fromEntries(Object.entries(choices.players).map(([id, p]) => [id, { ...p, ...evidence.players[id] }])) } : null;
  const counts = () => ({ actions: 0, top3: 0, top5: 0, supported: 0 });
  const result = { version: DRAFT_TENDENCY_VERSION, model: counts(), frequency: counts(),
    withGlobal: counts(), withoutGlobal: counts() };
  const add = (counter, predictions, heroId) => {
    counter.actions++; if (predictions.length) counter.supported++;
    if (predictions.slice(0, 3).some(r => r.heroId === heroId)) counter.top3++;
    if (predictions.slice(0, 5).some(r => r.heroId === heroId)) counter.top5++;
  };
  const board = [];
  for (const entry of draft) {
    const side = entry.side === 0 ? 'our' : 'opponent';
    if (entry.isPick) {
      const predictions = predictTeamPicks(choices, config, board, side, { useGlobal: false, limit: 1000 });
      add(result.model, predictions, entry.heroId);
      const baseline = [...predictions].sort((a, b) => b.frequency - a.frequency || a.heroId - b.heroId);
      add(result.frequency, baseline, entry.heroId);
      if (augmented) {
        add(result.withGlobal, predictTeamPicks(augmented, config, board, side), entry.heroId);
        add(result.withoutGlobal, predictTeamPicks(augmented, config, board, side, { useGlobal: false }), entry.heroId);
      }
    }
    board.push({ side, type: entry.isPick ? 'pick' : 'ban', heroId: entry.heroId });
  }
  return result;
}

function pickSummary(cases) {
  const rows = cases.map(r => r.pickPredictions).filter(Boolean);
  const methods = Object.fromEntries(['model', 'frequency', 'withGlobal', 'withoutGlobal'].map(method => {
    const totals = rows.reduce((sum, row) => Object.fromEntries(Object.keys(sum).map(key => [key, sum[key] + row[method][key]])),
      { actions: 0, top3: 0, top5: 0, supported: 0 });
    return [method, { ...totals, top3Rate: totals.actions ? totals.top3 / totals.actions : null,
      top5Rate: totals.actions ? totals.top5 / totals.actions : null }];
  }));
  return { version: DRAFT_TENDENCY_VERSION, games: rows.length, ...methods };
}

// League-only, chronological evaluation of the final ten heroes. It never uses
// current roster ordering, current hero profiles, public freshness markers, or
// post-game telemetry as a predictor. It does not evaluate hypothetical bans.
export function evaluateDraftHistory(records, meta, { minimumHistory = 30, maxMatches = 1000, previous = null, predictionEvidence = () => null } = {}) {
  const dated = records.matches.filter(m => cutoffFor(m) && [m.rad, m.dire].includes(m.winner));
  const candidates = dated.filter(eligible).sort((a, b) => cutoffFor(a).localeCompare(cutoffFor(b)) || a.leagueId - b.leagueId || a.id - b.id);
  const selected = candidates.slice(-maxMatches);
  const cases = [];
  const cached = new Map(previous?.modelVersion === MODEL_VERSION && previous?.version === DRAFT_EVALUATION_VERSION
    && previous?.pickPrediction?.overall.version === DRAFT_TENDENCY_VERSION
    ? (previous.cases || []).map(row => [row.matchId, row]) : []);
  const sourceKey = m => JSON.stringify([m.id, m.leagueId, m.date, m.kickoff, m.rad, m.dire, m.winner,
    m.players.map(p => [p.PlayerId, p.TeamId, p.HeroId]), m.draft]);
  const inputs = new Map(dated.map(m => [m.id, sourceKey(m)]));
  let history, key, before, policy, historyKey, warmupSkipped = 0;
  for (const match of selected) {
    const cutoff = cutoffFor(match), nextKey = `${cutoff}:${match.leagueId}`;
    if (key !== nextKey) {
      const patches = meta.patches.filter(p => p.startsAt <= cutoff);
      policy = { ...meta, asOf: cutoff, patches, current: patchAt(patches, cutoff), overrides: {} };
      before = dated.filter(m => m.leagueId <= match.leagueId && earlier(m, cutoff)
        && Date.parse(m.date) >= Date.parse(cutoff) - 5 * 366 * day);
      const hash = createHash('sha256').update(JSON.stringify([patches, cutoff, match.leagueId]));
      for (const prior of before) hash.update(inputs.get(prior.id));
      historyKey = hash.digest('hex'); history = null;
      key = nextKey;
    }
    if (before.length < minimumHistory) { warmupSkipped++; continue; }
    const extra = predictionEvidence(match, cutoff, policy);
    const inputKey = createHash('sha256').update(historyKey).update(inputs.get(match.id)).update(extra?.key || '').digest('hex');
    if (cached.get(match.id)?.inputKey === inputKey) { cases.push(cached.get(match.id)); continue; }
    history ||= summarizeDraftHistory({ matches: before, excludedUndated: 0 }, cutoff, policy, 'adaptive');
    const our = roster(match, match.rad), opponent = roster(match, match.dire);
    const config = { firstPick: true, ourTeam: String(match.rad), opponentTeam: String(match.dire), format,
      lineups: { our: our.map(p => ({ id: p.PlayerId, role: 0 })), opponent: opponent.map(p => ({ id: p.PlayerId, role: 0 })) } };
    const players = Object.fromEntries([...our, ...opponent].map(p => {
      const row = history.players[p.PlayerId];
      return [p.PlayerId, { ...row, heroes: Object.values(row?.heroes || {}), publicHeroes: [], publicFresh: false }];
    }));
    const data = { players, teams: history.teams, matchups: history.matchups, heroRates: history.heroRates, heroProfiles: {} };
    const board = our.flatMap((p, i) => [{ heroId: p.HeroId, playerId: p.PlayerId },
      { heroId: opponent[i].HeroId, playerId: opponent[i].PlayerId }]);
    const assessment = assessDraft(data, config, board);
    const components = Object.fromEntries(assessment.contributions.map(r => [r.key, r.delta]));
    cases.push({ matchId: match.id, inputKey, leagueId: match.leagueId, cutoff, priorMatches: history.matches,
      patch: patchAt(meta.patches, match.kickoff || match.date, Boolean(match.kickoff) || match.date.length > 10)?.key || 'unknown',
      radiantWon: match.winner === match.rad, delta: assessment.contributions.reduce((n, r) => n + r.delta, 0),
      baseline: components.lineup || 0, draftDelta: assessment.draftDelta,
      evidence: assessment.evidence.score, confidence: assessment.confidence, components,
      pickPredictions: evaluatePicks(match, history, config, data, policy, extra) });
  }
  // Entire days stay in one partition; a same-night series cannot straddle it.
  const days = [...new Set(cases.map(r => r.cutoff))];
  const recentFrom = days[Math.floor(days.length * .75)] || null;
  const recent = cases.filter(r => r.cutoff >= recentFrom);
  const split = selector => Object.fromEntries([...new Set(cases.map(selector))].map(key => {
    const rows = cases.filter(r => selector(r) === key);
    return [key, { games: rows.length, ...summarize(rows) }];
  }));
  return { version: DRAFT_EVALUATION_VERSION, modelVersion: MODEL_VERSION, asOf: meta.asOf,
    status: cases.length >= 100 && recent.length >= 30 ? 'measured' : 'limited',
    scope: 'Completed league lineups; historical outcomes only', minimumHistory,
    counts: { recorded: dated.length, eligible: candidates.length, evaluated: cases.length,
      incomplete: dated.length - candidates.length, warmupSkipped, capped: Math.max(0, candidates.length - selected.length) },
    overall: summarize(cases), recent: { from: recentFrom, games: recent.length, ...summarize(recent) },
    pickPrediction: { overall: pickSummary(cases), recent: pickSummary(recent),
      scope: 'Next recorded pick; earlier draft actions only. Player assignments and historical numbered roles are unknown.',
      globalStatus: cases.some(r => r.pickPredictions?.withGlobal.actions > 0) ? 'paired_comparison' : 'awaiting_dated_snapshots' },
    byPatch: split(r => r.patch), byLeague: split(r => String(r.leagueId)), byEvidence: split(r => r.confidence),
    limitations: ['All same-day results are excluded from each prediction.',
      'Public practice and curated position/composition profiles are not evaluated.',
      'Known final player/hero assignments are used; draft actions and recommendation alternatives are not evaluated.',
      'Patch transfer uses the stored calendar and default policy, without present-day private overrides.',
      'Games in a series are correlated; these counts do not establish statistical significance or causal draft advantage.',
      'Scores remain heuristic indices. This report does not convert them to win probabilities or change weights automatically.'],
    cases };
}
