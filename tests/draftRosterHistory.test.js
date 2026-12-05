import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRosterDraftHistory } from '../shared/draftRosterHistory.js';
import { DEFAULT_FORMAT } from '../shared/draftModel.js';

function game(id, date, { firstSide = 0, rad = 100, dire = 200 } = {}) {
  const counters = [0, 0];
  return { id, date, leagueId: 20, rad, dire, winner: rad,
    players: Array.from({ length: 10 }, (_, i) => ({ PlayerId: i + 1, HeroId: i + 1, TeamId: i < 5 ? rad : dire })),
    draft: DEFAULT_FORMAT.actions.map((action, draftOrder) => {
      const side = action[0] === 'A' ? firstSide : 1 - firstSide, isPick = Number(action[1] === 'P');
      return { side, isPick, draftOrder, heroId: isPick ? ++counters[side] + side * 5 : 20 + draftOrder };
    }) };
}
const read = (matches, ids = [1, 2, 3, 4, 5]) => buildRosterDraftHistory({ raw: matches }, ids);

test('roster draft history shows both teams, hero owners, global action order, phases and map-independent pick priority', () => {
  const match = game(1, '2026-01-01', { firstSide: 1 }); match.draft.reverse();
  const before = structuredClone(match);
  const [row] = read([match], [6, 7, 8, 9, 10]);
  assert.equal(row.selectedTeamId, 200);
  assert.equal(row.opponentTeamId, 100);
  assert.equal(row.selectedSide, 'Dire');
  assert.equal(row.firstPick, true);
  assert.equal(row.won, false);
  assert.equal(row.complete, true);
  assert.equal(row.rosterPlayers, 5);
  assert.deepEqual(row.actions.map(action => action.order), Array.from({ length: 24 }, (_, i) => i + 1));
  assert.deepEqual(row.actions.filter(action => action.side === 'selected' && action.isPick).map(action => [action.heroId, action.playerId, action.phase]),
    [[6, 6, 1], [7, 7, 2], [8, 8, 2], [9, 9, 2], [10, 10, 3]]);
  assert.equal(row.actions.filter(action => !action.isPick).every(action => action.playerId === null && action.phase === null), true);
  assert.deepEqual(match, before);
});

test('history follows at least three selected players across team IDs and sorts newest first without losing same-day games', () => {
  const a = game(1, '2026-01-01'), b = game(2, '2026-01-02', { rad: 300 }), c = game(3, '2026-01-02');
  b.players[3].PlayerId = 40; b.players[4].PlayerId = 50;
  const rows = read([a, b, c]);
  assert.deepEqual(rows.map(row => row.matchId), [3, 2, 1]);
  assert.equal(rows[1].selectedTeamId, 300);
  assert.equal(rows[1].rosterPlayers, 3);
  assert.deepEqual(read([a], [1, 2, 20, 21, 22]), []);
});

test('incomplete drafts retain real actions and their gaps while unknown order never becomes a first-pick claim', () => {
  const partial = game(1, '2026-01-01'); partial.draft.shift(); partial.draft.splice(2, 1);
  const [row] = read([partial]);
  assert.equal(row.complete, false);
  assert.equal(row.ordered, true);
  assert.equal(row.firstPick, null);
  assert.deepEqual(row.actions.slice(0, 3).map(action => action.order), [2, 3, 5], 'Missing actions are not renumbered away');
  const unknown = game(2, '2026-01-02'); delete unknown.draft[0].draftOrder;
  const [other] = read([unknown]);
  assert.equal(other.ordered, false);
  assert.equal(other.actions.every(action => action.order === null && action.phase === null), true);
});

test('history does not fabricate drafts from played lineups or attribute ambiguous hero ownership', () => {
  const noDraft = game(1, '2026-01-01'); noDraft.draft = [];
  assert.deepEqual(read([noDraft]), []);
  const ambiguous = game(2, '2026-01-02'); ambiguous.players[1].HeroId = 1;
  const [row] = read([ambiguous]);
  assert.equal(row.actions.find(action => action.heroId === 1).playerId, null);
  assert.equal(row.actions.find(action => action.heroId === 2).playerId, null);
});
