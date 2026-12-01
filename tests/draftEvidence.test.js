import test from 'node:test';
import assert from 'node:assert/strict';
import { heroEvidenceStrength, combineEvidence, rosterEvidence } from '../shared/draftEvidence.js';
import { analyzeDraft } from '../shared/draftModel.js';

function fixture() {
  const config = { seasonId: 1, ourTeam: 'a', opponentTeam: 'b', firstPick: true, radiant: true,
    asOf: '2026-12-01T12:00:00Z', format: { actions: ['AP','BP','AP','BP','AP','BP','AP','BP','AP','BP'] },
    lineups: { our: [1,2,3,4,5].map(id => ({ id, role: id })), opponent: [6,7,8,9,10].map(id => ({ id, role: id - 5 })) } };
  const data = { heroes: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: `Hero ${i + 1}` })),
    players: {}, teams: { a: { games: 0, heroes: {}, pairs: {} }, b: { games: 0, heroes: {}, pairs: {} } },
    heroProfiles: {}, matchups: {}, coverage: { public: { lookbackDays: 180 } } };
  for (let id = 1; id <= 10; id++) data.players[id] = { name: `Player ${id}`, games: 300, effectiveGames: 200, practiceGames: 200,
    publicHeroes: [], publicFresh: false, heroes: Array.from({ length: 19 }, (_, i) => ({ id: i + 1, games: 20, wins: 10,
      effectiveGames: 20, effectiveWins: 10, practiceGames: 20, currentGames: 10 })) };
  return { data, config };
}

test('evidence grows with retained samples and falls after a patch reset without forgetting familiarity', () => {
  const thin = heroEvidenceStrength({ games: 3, effectiveGames: 2, practiceGames: 3 });
  const established = heroEvidenceStrength({ games: 40, effectiveGames: 30, practiceGames: 35 });
  const reset = heroEvidenceStrength({ games: 40, effectiveGames: 0, practiceGames: 7 });
  assert.ok(established.score > thin.score);
  assert.equal(established.label, 'High');
  assert.equal(reset.score, 0);
  assert.equal(reset.practiceGames, 7);
  assert.ok(reset.warnings.some(w => w.includes('patch')));
  assert.equal(heroEvidenceStrength({ games: 20, effectiveGames: 20, wins: 0 }).score,
    heroEvidenceStrength({ games: 20, effectiveGames: 20, wins: 20 }).score, 'Confidence measures support, not winning');
});

test('fresh public practice contributes evidence; stale or unsupported public inputs cannot create High confidence', () => {
  const league = { games: 10, effectiveGames: 5 }, practice = { games: 100, weightedGames: 60 };
  const without = heroEvidenceStrength(league);
  const fresh = heroEvidenceStrength(league, practice, { publicFresh: true });
  const stale = heroEvidenceStrength(league, practice, { publicFresh: false });
  assert.ok(fresh.score > without.score);
  assert.equal(stale.score, without.score);
  assert.equal(heroEvidenceStrength({}, practice, { publicFresh: true }).label, 'Low');
  assert.ok(stale.warnings.some(w => w.includes('stale')));
  assert.ok(heroEvidenceStrength({ games: 100, effectiveGames: 90 }, {}, { stale: true }).score < 40);
});

test('a missing player lowers roster evidence and an untested five cannot inherit strong team chemistry', () => {
  const { data, config } = fixture();
  data.intelligence = { our: { chemistry: { exact: { games: 30 } } } };
  const established = rosterEvidence(data, config, 'our');
  data.intelligence.our.chemistry.exact.games = 0;
  const newFive = rosterEvidence(data, config, 'our');
  assert.ok(newFive.score < established.score);
  assert.notEqual(newFive.label, 'High');
  data.players[5] = { name: 'New player', publicHeroes: [] };
  const missing = rosterEvidence(data, config, 'our');
  assert.equal(missing.known, 4);
  assert.ok(missing.score < newFive.score);
  assert.ok(missing.reasons.some(r => r.includes('historical')));
  assert.ok(combineEvidence([{ score: 95 }, { score: 0 }]).score < 40);
});

test('recommendations prioritize important composition needs over miscellaneous traits', () => {
  const { data, config } = fixture();
  for (const id of [1,2,3,6,7,8]) data.heroProfiles[id] = { roles: [], tags: ['damage'] };
  data.heroProfiles[10] = { roles: [], tags: ['initiation', 'lockdown'] };
  data.heroProfiles[11] = { roles: [], tags: ['physical', 'pure', 'early', 'late'] };
  const board = [1,6,2,7,3,8].map(heroId => ({ heroId }));
  const model = analyzeDraft(data, config, board);
  const useful = model.recommendations.find(r => r.heroId === 10), incidental = model.recommendations.find(r => r.heroId === 11);
  assert.ok(useful.priority > incidental.priority);
  assert.match(useful.headline, /initiation/);
  assert.ok(model.needs.our.urgent.includes('lockdown'));
  delete data.heroProfiles[1];
  const unclassified = analyzeDraft(data, config, board);
  assert.equal(unclassified.needs.our.reliable, false);
  assert.deepEqual(unclassified.needs.our.urgent, []);
  assert.equal(unclassified.recommendations.find(r => r.heroId === 10).signals.composition.bonus, 0);
});

test('an observed losing record stays assigned to the observed player instead of an unseen neutral alternative', () => {
  const { data, config } = fixture();
  for (const player of Object.values(data.players)) player.heroes = [];
  data.players[5].heroes = [{ id: 5, games: 20, wins: 0, effectiveGames: 20, effectiveWins: 0, practiceGames: 20 }];
  const model = analyzeDraft(data, config, []);
  assert.equal(model.recommendations.length, 1);
  assert.equal(model.recommendations[0].heroId, 5);
  assert.equal(model.recommendations[0].playerId, 5);
});

test('unobserved heroes remain manually playable but do not receive invented recommendations', () => {
  const { data, config } = fixture();
  assert.equal(analyzeDraft(data, config).recommendations.some(r => r.heroId === 20), false);
  assert.equal(analyzeDraft(data, config, [{ heroId: 20 }]).valid, true);
});

test('stale public results lose performance confidence while recorded practice remains usable for comfort', () => {
  const { data, config } = fixture();
  for (const player of Object.values(data.players)) player.heroes = [];
  data.players[5].publicHeroes = [{ id: 5, games: 40, wins: 30, weightedGames: 20, weightedWins: 15, baseline: .5, practiceGames: 30 }];
  data.players[5].publicGames = 40; data.players[5].publicPracticeGames = 30;
  const model = analyzeDraft(data, config, []);
  assert.equal(model.recommendations[0].heroId, 5);
  assert.equal(model.recommendations[0].playerId, 5);
  assert.equal(model.recommendations[0].evidence.retainedPublic, 0);
  assert.ok(model.recommendations[0].cautions.some(c => c.includes('stale')));
});

test('draft evidence exposes missing matchup/profile support and respects stale snapshots and early phases', () => {
  const { data, config } = fixture();
  const board = [1,6,2,7,3,8].map(heroId => ({ heroId }));
  const sparse = analyzeDraft(data, config, board);
  assert.equal(sparse.evidence.profileCoverage, 0);
  assert.equal(sparse.evidence.matchupCoverage, 0);
  for (const hero of data.heroes) data.heroProfiles[hero.id] = { roles: [1,2,3,4,5], tags: ['damage'] };
  for (const a of [1,2,3]) for (const b of [6,7,8]) data.matchups[`${a}:${b}`] = { games: 20, wins: 10, effectiveGames: 20, effectiveWins: 10 };
  const supported = analyzeDraft(data, config, board);
  assert.ok(supported.evidence.score > sparse.evidence.score);
  assert.equal(supported.confidence, 'High');
  const withoutRoles = { ...data, heroProfiles: Object.fromEntries(Object.entries(data.heroProfiles).map(([id, p]) => [id, { ...p, roles: [] }])) };
  assert.notEqual(analyzeDraft(withoutRoles, config, board).confidence, 'High');
  assert.notEqual(analyzeDraft(data, config, board.slice(0, 2)).confidence, 'High');
  const stale = analyzeDraft({ ...data, analytics: { stale: true } }, config, board);
  assert.ok(stale.evidence.score < 40);
  assert.ok(stale.recommendations.every(r => r.evidence.score < 40));
});
