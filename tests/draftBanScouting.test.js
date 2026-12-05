import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBanScouting, buildLeagueWindow } from '../shared/draftBanScouting.js';

const patches = [
  { key: '1.0', startsAt: '2026-01-01T00:00:00Z', major: true, heroes: {} },
  { key: '2.0', startsAt: '2026-03-01T00:00:00Z', major: true, heroes: { 50: 'reset' } },
];
const A = [1, 2, 3, 4, 5], B = [11, 12, 13, 14, 15], C = [21, 22, 23, 24, 25];
const lineup = ids => ids.map(id => ({ id, role: null }));

// Opening bans, then picks (heroes go to each side's players in order), then later bans.
function game(id, date, { radiant, dire, opening = [], picks = [[], []], late = [] }) {
  const draft = [], players = [];
  const add = (side, heroId, isPick) => draft.push({ heroId, side, isPick: isPick ? 1 : 0, draftOrder: draft.length });
  for (const [side, heroId] of opening) add(side, heroId, false);
  for (const side of [0, 1]) picks[side].forEach((heroId, i) => {
    add(side, heroId, true);
    players.push({ PlayerId: (side === 0 ? radiant : dire)[i], HeroId: heroId, TeamId: side === 0 ? 100 : 200 });
  });
  for (const [side, heroId] of late) add(side, heroId, false);
  return { id, leagueId: 1, rad: 100, dire: 200, date, kickoff: null, players, draft };
}

const history = extra => ({ meta: { patches }, raw: [
  game(1, '2026-02-10', { radiant: A, dire: B, opening: [[0, 30], [1, 31], [0, 32]],
    picks: [[40, 41, 42, 43, 44], [50, 51, 52, 53, 54]], late: [[0, 50]] }),
  game(2, '2026-03-05', { radiant: C, dire: A, opening: [[1, 30], [0, 33], [1, 34]],
    picks: [[60, 61, 62, 63, 64], [41, 42, 43, 44, 45]] }),
  game(3, '2026-03-06', { radiant: B, dire: C, opening: [[0, 35], [1, 50]],
    picks: [[50, 51, 55, 56, 57], [65, 66, 67, 68, 69]] }),
  // After the cutoff: never counted.
  game(4, '2026-03-25', { radiant: A, dire: B, opening: [[0, 99], [0, 99 + 1]], picks: [[40, 41, 42, 43, 44], [50, 51, 52, 53, 54]] }),
  ...extra,
] });
const players = { 13: { recentPublicHeroes: [{ id: 70, games: 4 }] }, 14: { recentPublicHeroes: [{ id: 71, games: 2 }] } };

test('ban scouting counts opening bans and targets the other lineup’s recent pools', () => {
  const result = buildBanScouting({ history: history([]), banning: lineup(A), against: lineup(B), players, asOf: '2026-03-20T00:00:00Z' });
  assert.equal(result.drafts, 2);
  assert.equal(result.openingDrafts, 2);
  assert.equal(result.facedDrafts, 1);
  // Only bans before the first pick, by the roster's side, repeated in two drafts.
  assert.deepEqual(result.opening, [{ heroId: 30, bans: 2 }]);
  assert.deepEqual(result.league, { drafts: 3, window: 'recent', patch: '2.0', days: 45, patchIsRecent: true });

  const byHero = Object.fromEntries(result.targets.map(row => [row.heroId, row]));
  // Two league games, or three recent pubs, make a hero a target; one game or two pubs do not.
  assert.deepEqual(Object.keys(byHero).map(Number).sort((a, b) => a - b), [50, 51, 70]);
  assert.equal(result.targets[0].heroId, 50);
  assert.deepEqual(byHero[50], { heroId: 50, playerId: 11, leagueGames: 2, sincePatchGames: 1, publicGames: 0,
    comfort: 1, leagueBanRate: 2 / 3, rosterBans: 1, facedBans: 1 });
  assert.equal(byHero[70].playerId, 13);
  assert.equal(byHero[70].leagueGames, 0);
  assert.equal(byHero[70].publicGames, 4);
});

test('league ban rates use the current major patch once it has enough drafts', () => {
  const extra = Array.from({ length: 15 }, (_, i) => game(100 + i, '2026-03-10', { radiant: C, dire: C.map(id => id + 10),
    opening: [[0, 80]], picks: [[60, 61, 62, 63, 64], [65, 66, 67, 68, 69]] }));
  const result = buildBanScouting({ history: history(extra), banning: lineup(A), against: lineup(B), players, asOf: '2026-03-20T00:00:00Z' });
  assert.equal(result.league.window, 'patch');
  assert.equal(result.league.drafts, 17);
  // Hero 50 was banned in one post-patch draft out of 17.
  assert.equal(result.targets.find(row => row.heroId === 50).leagueBanRate, 1 / 17);
});

test('the league window counts picks and bans per hero in the same drafts', () => {
  const league = buildLeagueWindow(history([]), '2026-03-20T00:00:00Z');
  assert.equal(league.drafts, 3);
  assert.equal(league.bans[30], 2);
  assert.equal(league.picks[50], 2);
  assert.equal(league.patchStartsAt, '2026-03-01T00:00:00Z');
});
