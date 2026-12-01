import test from 'node:test';
import assert from 'node:assert/strict';
import { predictTeamPicks, buildTeamDraftProfile } from '../shared/draftTendencies.js';
import { evaluateDraftHistory } from '../analytics/draftEvaluation.js';

const patch = { key: 'test', startsAt: '2025-01-01T00:00:00Z', notesKnown: true, major: true, heroes: {} };
const meta = { asOf: '2026-02-01T00:00:00Z', current: patch, patches: [patch], overrides: {} };
function fixture() {
  const lineup = [1,2,3,4,5].map(id => ({ id, role: id }));
  const config = { lineups: { our: lineup, opponent: [6,7,8,9,10].map(id => ({ id, role: 0 })) } };
  const data = { players: {}, heroes: [1,2,3,4,5,6,7,8,9,10,11,12].map(id => ({ id })), heroProfiles: {},
    heroRates: {}, teamDraftProfiles: {}, globalMeta: { usable: true, heroes: {} } };
  for (let id = 1; id <= 10; id++) data.players[id] = { heroes: [], publicHeroes: [], publicFresh: true };
  for (const hero of data.heroes) {
    data.heroRates[hero.id] = { games: 20, practiceGames: 20 };
    data.globalMeta.heroes[hero.id] = { pickShare: 1 / 12, winRate: .5, cmEnabled: true };
  }
  return { data, config };
}

test('public practice can surface a new hero while a popular global hero cannot invent personal support', () => {
  const { data, config } = fixture();
  data.players[1].publicHeroes = [{ id: 1, games: 40, practiceGames: 35, recentPracticeGames: 20,
    weightedGames: 15, weightedWins: 9, baseline: .5 }];
  data.globalMeta.heroes[2].pickShare = .8;
  const rows = predictTeamPicks(data, config, [], 'our');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].heroId, 1);
  assert.equal(rows[0].playerId, 1);
  assert.equal(rows[0].signals.usedGlobal, true);
  assert.ok(rows[0].signals.publicAffinity > 1);
  assert.equal(rows[0].evidence.label, 'Low', 'Global volume cannot establish personal league evidence');
});

test('known assignments, selected positions, bans and five distinct players constrain predicted picks', () => {
  const { data, config } = fixture();
  data.players[1].heroes = [1,11].map(id => ({ id, games: 30, practiceGames: 30 }));
  data.players[2].heroes = [{ id: 2, games: 10, practiceGames: 10 }];
  data.heroProfiles[1] = { roles: [1] }; data.heroProfiles[11] = { roles: [1] };
  data.heroProfiles[2] = { roles: [2] };
  const board = [{ side: 'our', type: 'pick', heroId: 1, playerId: 1 }, { side: 'opponent', type: 'ban', heroId: 12 }];
  const rows = predictTeamPicks(data, config, board, 'our');
  assert.deepEqual(rows.map(r => r.heroId), [2]);
  assert.equal(rows[0].playerId, 2);
  assert.deepEqual(predictTeamPicks(data, config, [...board, ...[2,3,4,5].map(heroId => ({ side: 'our', type: 'pick', heroId }))], 'our'), []);
});

test('global rate adjustment is bounded, stale public outcomes are excluded, and missing global data falls back cleanly', () => {
  const { data, config } = fixture();
  data.players[1].publicHeroes = [{ id: 1, games: 20, practiceGames: 18, recentPracticeGames: 10, weightedGames: 10, weightedWins: 10, baseline: .5 }];
  data.players[1].publicFresh = false;
  const stale = predictTeamPicks(data, config, [], 'our')[0];
  assert.equal(stale.signals.publicResidual, 0);
  data.globalMeta = { usable: false, heroes: {} };
  const fallback = predictTeamPicks(data, config, [], 'our')[0];
  assert.equal(fallback.signals.usedGlobal, false);
  assert.equal(fallback.evidence.retainedPublic, 0);
  assert.ok(Number.isFinite(fallback.weight));
});

test('roster habits follow selected players across team IDs and retain draft stage only when order is known', () => {
  const players = Array.from({ length: 10 }, (_, i) => ({ PlayerId: i + 1, TeamId: i < 5 ? 100 : 200, HeroId: i + 1 }));
  const draft = players.map((p, i) => ({ heroId: p.HeroId, side: i < 5 ? 0 : 1, isPick: 1, draftOrder: i }));
  const history = { raw: [{ id: 1, rad: 100, dire: 200, date: '2026-01-01', players, draft },
    { id: 2, rad: 300, dire: 200, date: '2026-01-02', players: players.map(p => p.TeamId === 100 ? { ...p, TeamId: 300 } : p), draft: [] }] };
  const profile = buildTeamDraftProfile(history, [1,2,3,4,5], meta);
  assert.equal(profile.games, 2);
  assert.equal(profile.heroes[1].picks, 2);
  assert.ok(profile.heroes[1].weight > profile.heroes[1].stages[1]);
  assert.equal(buildTeamDraftProfile(history, [1,2,11,12,13], meta).games, 0);
});

test('next-pick replay evaluates each unrevealed action and keeps the global comparison pending without dated evidence', () => {
  const game = (id, date) => ({ id, date, leagueId: 1, rad: 100, dire: 200, winner: 100,
    players: Array.from({ length: 10 }, (_, i) => ({ PlayerId: i + 1, HeroId: i + 1, TeamId: i < 5 ? 100 : 200 })),
    draft: Array.from({ length: 10 }, (_, i) => ({ heroId: i + 1, side: i < 5 ? 0 : 1, isPick: 1, draftOrder: i })) });
  const matches = [game(1, '2026-01-01'), game(2, '2026-01-02'), game(3, '2026-01-03')];
  const report = evaluateDraftHistory({ matches }, meta, { minimumHistory: 1 });
  assert.equal(report.pickPrediction.overall.games, 2);
  assert.equal(report.pickPrediction.overall.model.actions, 20);
  assert.equal(report.pickPrediction.overall.model.top5Rate, 1);
  assert.equal(report.pickPrediction.overall.withGlobal.actions, 0);
  assert.equal(report.pickPrediction.globalStatus, 'awaiting_dated_snapshots');
  const changed = matches.map(m => m.id === 2 ? { ...m, draft: m.draft.map(r => ({ ...r, draftOrder: 9 - r.draftOrder })) } : m);
  const after = evaluateDraftHistory({ matches: changed }, meta, { minimumHistory: 1 });
  assert.equal(after.cases[0].priorMatches, report.cases[0].priorMatches);
});
