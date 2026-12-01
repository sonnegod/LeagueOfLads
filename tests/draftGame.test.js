import test from 'node:test';
import assert from 'node:assert/strict';
import { inferDraftSide, observedGameDraft, gameDraftPhase, gameDraftInsights } from '../shared/draftGame.js';
import { buildTeamDraftProfile } from '../shared/draftTendencies.js';
import { DEFAULT_FORMAT, sequenceFor } from '../shared/draftModel.js';
import { emptyDraftPlan } from '../shared/draftPlan.js';

function fixture() {
  const config = { ourTeam: 'us', opponentTeam: 'them', firstPick: true, format: DEFAULT_FORMAT,
    lineups: { our: [1,2,3,4,5].map(id => ({ id, role: 0 })), opponent: [6,7,8,9,10].map(id => ({ id, role: 0 })) } };
  const data = { heroes: Array.from({ length: 30 }, (_, i) => ({ id: i + 1 })), teams: { us: { teamId: 100 }, them: { teamId: 200 } }, players: {},
    heroProfiles: {}, heroRates: {}, matchups: {}, teamDraftProfiles: {} };
  for (let id = 1; id <= 10; id++) data.players[id] = { id, heroes: [{ id, games: 20, practiceGames: 20 }], publicHeroes: [], publicFresh: true };
  return { data, config };
}

test('live side matching follows linked team IDs and roster overlap, never an unrecognized team name', () => {
  const { data, config } = fixture();
  assert.equal(inferDraftSide({ RadiantTeamId: 200, DireTeamId: 100, RadiantTeamName: 'Changed name' }, data, config), 'dire');
  assert.equal(inferDraftSide({ RadiantTeamId: 0, DireTeamId: 0, Players: [1,2,3].map(account_id => ({ account_id, team: 1 })) }, data, config), 'dire');
  assert.equal(inferDraftSide({ RadiantTeamName: 'us', Players: [{ account_id: 1, team: 0 }] }, data, config), null);
  assert.equal(inferDraftSide({ RadiantTeamId: 200, DireTeamId: 300 }, data, config), null, 'An opponent playing another team is not this matchup');
  assert.equal(inferDraftSide({ Players: [6,7,8].map(account_id => ({ account_id, team: 0 })) }, data, config), null, 'Opponent roster alone cannot identify our game');
  assert.equal(inferDraftSide({ Players: [1,2,3,6,7,8].map(account_id => ({ account_id, team: 0 })) }, data, config), null);
});

test('live drafts retain team/type and player ownership without inventing chronological order or duplicate heroes', () => {
  const match = { RadiantBans: [{ hero_id: 3 }], DireBans: [], RadiantPicks: [{ hero_id: 1 }, { hero_id: 0 }, { hero_id: 1 }],
    Players: [{ team: 0, hero_id: 1, account_id: 1 }, { team: 1, hero_id: 6, account_id: 6 }] };
  const rows = observedGameDraft(match, 'dire');
  assert.deepEqual(rows.map(r => [r.heroId, r.side, r.type]), [[3, 'opponent', 'ban'], [1, 'opponent', 'pick'], [6, 'our', 'pick']]);
  assert.equal(rows.find(r => r.heroId === 6).fromPlayers, true);
  assert.equal(rows.find(r => r.heroId === 1).playerId, 1);
  assert.equal(rows.every(r => r.index === undefined), true);
  assert.deepEqual(observedGameDraft(match, null), []);
});

test('phase inference requires counts matching the selected format and never changes the practice board', () => {
  const { config } = fixture(), sequence = sequenceFor(config);
  const observed = sequence.slice(0, 12).map((r, i) => ({ heroId: i + 1, side: r.side, type: r.type }));
  const before = structuredClone(observed);
  assert.equal(gameDraftPhase(observed, config).phase, 'middle');
  assert.equal(gameDraftPhase([...observed].reverse(), config).phase, 'middle', 'Global observation order is irrelevant');
  assert.equal(gameDraftPhase(observed.filter(r => r.type === 'pick'), config), null, 'Missing bans do not become a fabricated phase');
  assert.equal(gameDraftPhase(sequence.map((r, i) => ({ ...r, heroId: i + 1 })), config).complete, true);
  assert.deepEqual(observed, before);
});

test('live insights hide taken heroes, show only supported matchup associations, and retain plan statuses', () => {
  const { data, config } = fixture();
  data.matchups['6:1'] = { games: 20, wins: 16, effectiveGames: 12, effectiveWins: 10 };
  data.matchups['2:7'] = { games: 12, wins: 10, effectiveGames: 8, effectiveWins: 7 };
  data.matchups['8:1'] = { games: 4, wins: 4, effectiveGames: 4, effectiveWins: 4 };
  data.teamDraftProfiles.opponent = { games: 8, total: 0, stages: {}, phaseGames: { 2: 8 },
    heroes: { 6: { picks: 4, weight: 0, stages: {}, phases: { 2: 3 } }, 8: { picks: 1, weight: 0, stages: {}, phases: { 1: 1 } } } };
  const plan = { ...emptyDraftPlan(), targets: [{ heroId: 6, kind: 'ban', phase: 'middle', note: '', playerId: 6 },
    { heroId: 2, kind: 'pick', phase: 'late', note: '', playerId: 2 }] };
  const observed = [{ heroId: 1, side: 'our', type: 'pick', playerId: 1 }, { heroId: 7, side: 'opponent', type: 'pick', playerId: 7 }];
  const before = structuredClone(plan);
  const insights = gameDraftInsights(data, config, plan, observed);
  assert.equal(insights.threats[0].heroId, 6);
  assert.equal(insights.threats[0].matchup.againstId, 1);
  assert.equal(insights.threats.some(r => r.heroId === 8), false, 'Four games cannot establish a matchup insight');
  assert.equal(insights.responses[0].heroId, 2);
  assert.deepEqual(insights.phaseHabits.map(r => [r.heroId, r.phase, r.games, r.drafts]), [[6, 2, 3, 8]]);
  const banned = gameDraftInsights(data, config, plan, [...observed, { heroId: 6, side: 'our', type: 'ban' }]);
  assert.equal(banned.threats.length, 0);
  assert.equal(banned.phaseHabits.length, 0);
  assert.equal(banned.targets[0].taken.type, 'ban');
  const full = gameDraftInsights(data, config, plan, [...observed,
    ...[11,12,13,14].map(heroId => ({ heroId, type: 'pick', side: 'our' })),
    ...[15,16,17,18].map(heroId => ({ heroId, type: 'pick', side: 'opponent' }))]);
  assert.deepEqual(full.threats, []); assert.deepEqual(full.responses, []); assert.deepEqual(full.phaseHabits, []);
  assert.deepEqual(plan, before, 'Live observations leave preparation unchanged');
});

test('actual phase habits require complete contiguous draft order; an ordinal or missing ban cannot fabricate a phase', () => {
  const players = Array.from({ length: 10 }, (_, i) => ({ PlayerId: i + 1, TeamId: i < 5 ? 100 : 200, HeroId: i + 1 }));
  const counters = [0, 0], draft = DEFAULT_FORMAT.actions.map((action, draftOrder) => {
    const side = action[0] === 'A' ? 0 : 1, isPick = Number(action[1] === 'P');
    return { side, isPick, draftOrder, heroId: isPick ? ++counters[side] + side * 5 : 20 + draftOrder };
  });
  const patch = { key: 'test', startsAt: '2025-01-01T00:00:00Z', notesKnown: true, major: true, heroes: {} };
  const meta = { asOf: '2026-02-01T00:00:00Z', current: patch, patches: [patch], overrides: {} };
  const match = { id: 1, rad: 100, dire: 200, date: '2026-01-01', players, draft };
  const profile = buildTeamDraftProfile({ raw: [match] }, [1,2,3,4,5], meta);
  assert.deepEqual(profile.heroes[2].phases, { 2: 1 });
  assert.deepEqual(profile.heroes[1].phases, { 1: 1 });
  assert.deepEqual(profile.heroes[5].phases, { 3: 1 });
  assert.deepEqual(profile.phaseGames, { 1: 1, 2: 1, 3: 1 });
  const missing = buildTeamDraftProfile({ raw: [{ ...match, draft: draft.filter(r => r.draftOrder !== 10) }] }, [1,2,3,4,5], meta);
  assert.deepEqual(missing.heroes[2].phases, {});
  const noBans = buildTeamDraftProfile({ raw: [{ ...match, draft: draft.filter(r => r.isPick) }] }, [1,2,3,4,5], meta);
  assert.deepEqual(noBans.heroes[2].phases, {});
});
