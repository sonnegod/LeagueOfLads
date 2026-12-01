import test from 'node:test';
import assert from 'node:assert/strict';
import { pooledHeroSignal, playerHeroFit } from '../shared/draftSignals.js';
import { assessDraft, analyzeDraft } from '../shared/draftModel.js';
import { summarizeDraftHistory } from '../config/draftHistory.js';
import { evaluateDraftHistory } from '../analytics/draftEvaluation.js';

const patch = { key: 'test', startsAt: '2025-01-01T00:00:00Z', major: true, notesKnown: true, heroes: {} };
const meta = { asOf: '2026-02-01T00:00:00Z', patches: [patch], current: patch, overrides: {} };
function game(id, date, won = true) {
  return { id, leagueId: 20, date, rad: 100, dire: 200, winner: won ? 100 : 200, draft: [],
    players: Array.from({ length: 10 }, (_, i) => ({ PlayerId: i + 1, HeroId: i + 1, TeamId: i < 5 ? 100 : 200 })) };
}

test('small hero records borrow support without reusing personal outcomes in their population baseline', () => {
  const player = { games: 32, wins: 18, effectiveGames: 32, effectiveWins: 18,
    heroes: [{ id: 1, games: 2, wins: 2, effectiveGames: 2, effectiveWins: 2 }], publicHeroes: [] };
  const data = { players: { 1: player }, heroRates: { 1: { games: 42, wins: 26, effectiveGames: 42, effectiveWins: 26 } } };
  const thin = pooledHeroSignal(data, 1, 1);
  assert.equal(thin.otherHeroGames, 40);
  assert.equal(thin.otherPlayerGames, 30);
  assert.equal(thin.heroBaseline, (24 + 10) / 60);
  assert.ok(thin.estimate > thin.prior && thin.estimate < 1);
  assert.equal(thin.personalWeight, 2 / 12);
  player.heroes[0] = { id: 1, games: 20, wins: 20, effectiveGames: 20, effectiveWins: 20 };
  player.games += 18; player.wins += 18; player.effectiveGames += 18; player.effectiveWins += 18;
  data.heroRates[1] = { games: 60, wins: 44, effectiveGames: 60, effectiveWins: 44 };
  const established = pooledHeroSignal(data, 1, 1);
  assert.equal(established.prior, thin.prior, 'Additional personal games do not contaminate the borrowed prior');
  assert.ok(established.personalWeight > thin.personalWeight);
  assert.ok(established.estimate > thin.estimate);
  assert.ok(playerHeroFit(data, 1, 1).fit <= 1);
});

test('All Pick player records support hero baselines and matchups without invented draft actions', () => {
  const history = summarizeDraftHistory({ matches: [game(1, '2026-01-01')], excludedUndated: 0 }, meta.asOf, meta, 'adaptive');
  assert.equal(history.heroRates[1].games, 1);
  assert.equal(history.matchups['1:6'].games, 1);
  assert.equal(history.teams[100].pairs['1:2'].games, 1);
  assert.equal(Object.keys(history.teams[100].heroes).length, 0, 'Actual draft tendencies remain unknown');
});

test('historical replay excludes the current game, all same-day results, and future outcomes', () => {
  const matches = [game(1, '2026-01-01'), game(2, '2026-01-02'), game(3, '2026-01-03'),
    game(4, '2026-01-03T20:00:00Z'), game(5, '2026-01-04'), game(6, '2026-01-05')];
  const report = evaluateDraftHistory({ matches }, meta, { minimumHistory: 1 });
  const selected = report.cases.find(r => r.matchId === 3);
  assert.equal(selected.priorMatches, 2);
  assert.equal(report.cases.find(r => r.matchId === 4).priorMatches, 2);
  const changed = matches.map(m => m.id >= 3 ? { ...m, winner: 200 } : m);
  const after = evaluateDraftHistory({ matches: changed }, meta, { minimumHistory: 1 }).cases.find(r => r.matchId === 3);
  assert.equal(after.delta, selected.delta);
  assert.deepEqual(after.components, selected.components);
  assert.notEqual(after.radiantWon, selected.radiantWon);
  const curated = evaluateDraftHistory({ matches }, { ...meta, overrides: { 'test:0': { transfer: 0 } } }, { minimumHistory: 1 });
  assert.deepEqual(curated.cases, report.cases, 'Present-day private overrides cannot rewrite historical evidence');
});

test('incomplete lineups and warm-up games are excluded with explicit denominators; ties cannot improve coverage', () => {
  const bad = game(3, '2026-01-03'); bad.players.pop();
  const report = evaluateDraftHistory({ matches: [game(1, '2026-01-01'), game(2, '2026-01-02'), bad] }, meta, { minimumHistory: 1 });
  assert.equal(report.counts.incomplete, 1);
  assert.equal(report.counts.warmupSkipped, 1);
  assert.equal(report.counts.evaluated, 1);
  assert.equal(report.overall.signals.matchups.tied, 1);
  assert.equal(report.overall.signals.matchups.decided, 0);
  assert.equal(report.overall.signals.matchups.accuracy, null);
  assert.equal(report.overall.signals.matchups.allGameCredit, .5);
  assert.equal(report.status, 'limited');
});

test('live drafting and replay share exactly the same assessment, with lineup form separate from draft fit', () => {
  const matches = [game(1, '2026-01-01'), game(2, '2026-01-02')];
  const history = summarizeDraftHistory({ matches, excludedUndated: 0 }, meta.asOf, meta, 'adaptive');
  const players = Object.fromEntries(Object.entries(history.players).map(([id, p]) => [id, { ...p, heroes: Object.values(p.heroes), publicHeroes: [] }]));
  const data = { players, heroRates: history.heroRates, matchups: history.matchups, teams: history.teams,
    heroes: Array.from({ length: 10 }, (_, i) => ({ id: i + 1 })), heroProfiles: {} };
  const config = { ourTeam: '100', opponentTeam: '200', firstPick: true,
    format: { actions: ['AP','BP','AP','BP','AP','BP','AP','BP','AP','BP'] },
    lineups: { our: [1,2,3,4,5].map(id => ({ id, role: 0 })), opponent: [6,7,8,9,10].map(id => ({ id, role: 0 })) } };
  const board = [1,6,2,7,3,8,4,9,5,10].map(heroId => ({ heroId, playerId: heroId }));
  const live = analyzeDraft(data, config, board), replay = assessDraft(data, config, board);
  assert.deepEqual(live.contributions, replay.contributions);
  assert.equal(live.score, replay.score);
  assert.ok(live.baseline.score > 50);
  assert.ok(Math.abs(live.score - (live.baseline.score + live.draftDelta)) <= .5);
});

test('repeated replays reuse only unchanged historical cases and invalidate corrected outcomes', () => {
  const matches = [game(1, '2026-01-01'), game(2, '2026-01-02'), game(3, '2026-01-03'), game(4, '2026-01-04')];
  const previous = evaluateDraftHistory({ matches }, meta, { minimumHistory: 1 });
  const repeated = evaluateDraftHistory({ matches }, meta, { minimumHistory: 1, previous });
  assert.equal(repeated.cases[0], previous.cases[0], 'Unchanged predictions are reused');
  const revised = matches.map(m => m.id === 3 ? { ...m, winner: 200 } : m);
  const changed = evaluateDraftHistory({ matches: revised }, meta, { minimumHistory: 1, previous });
  assert.equal(changed.cases[0], previous.cases[0], 'Earlier days are unaffected by a later correction');
  assert.notEqual(changed.cases[1].inputKey, previous.cases[1].inputKey);
  assert.notEqual(changed.cases[2].inputKey, previous.cases[2].inputKey);
  assert.equal(changed.cases[1].delta, previous.cases[1].delta, 'The corrected game cannot influence its own prediction');
  assert.notEqual(changed.cases[1].radiantWon, previous.cases[1].radiantWon);
});
