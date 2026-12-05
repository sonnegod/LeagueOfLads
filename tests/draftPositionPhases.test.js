import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDraftPositionPhases } from '../shared/draftPositionPhases.js';
import { DEFAULT_FORMAT } from '../shared/draftModel.js';

const lineup = [1, 2, 3, 4, 5].map(id => ({ id, role: id }));
function game({ firstSide = 0, rad = 100, dire = 200 } = {}) {
  const counters = [0, 0];
  return { rad, dire, players: Array.from({ length: 10 }, (_, i) => ({ PlayerId: i + 1, HeroId: i + 1, TeamId: i < 5 ? rad : dire })),
    draft: DEFAULT_FORMAT.actions.map((action, draftOrder) => {
      const side = action[0] === 'A' ? firstSide : 1 - firstSide, isPick = Number(action[1] === 'P');
      return { side, isPick, draftOrder, heroId: isPick ? ++counters[side] + side * 5 : 20 + draftOrder };
    }) };
}
const read = (matches, players = lineup) => buildDraftPositionPhases({ raw: matches }, players);

test('phase positions split by actual first pick, independently of Radiant, team IDs, and input row order', () => {
  const first = game(), second = game({ firstSide: 1, rad: 300 });
  second.draft.reverse();
  const before = structuredClone([first, second]);
  const result = read([first, second]);
  assert.equal(result.games, 2);
  assert.equal(result.first.drafts, 1);
  assert.equal(result.second.drafts, 1);
  assert.deepEqual(result.first.positions[1], { games: 1, phases: [1, 0, 0] });
  assert.deepEqual(result.first.positions[5], { games: 1, phases: [0, 0, 1] });
  assert.deepEqual(result.second.positions[1], { games: 1, phases: [1, 0, 0] });
  assert.deepEqual([first, second], before, 'Published source facts are unchanged');
});

test('per-position denominators track observed hero owners and respond to selected lineup position changes', () => {
  const a = game(), b = game();
  [b.players[1].HeroId, b.players[4].HeroId] = [b.players[4].HeroId, b.players[1].HeroId];
  const result = read([a, b]);
  assert.deepEqual(result.first.positions[2], { games: 2, phases: [0, 1, 1] });
  assert.deepEqual(result.first.positions[5], { games: 2, phases: [0, 1, 1] });
  const swapped = lineup.map(player => ({ ...player, role: player.role === 1 ? 5 : player.role === 5 ? 1 : player.role }));
  assert.deepEqual(read([a], swapped).first.positions[5], { games: 1, phases: [1, 0, 0] });
  assert.equal(result.basis, 'selected_lineup');
});

test('stand-ins and unassigned positions stay unknown and cannot dilute mapped-position percentages', () => {
  const match = game();
  match.players[3].PlayerId = 40; match.players[4].PlayerId = 50;
  const result = read([match], lineup.map(player => ({ ...player, role: player.id === 2 ? 0 : player.role })));
  assert.equal(result.first.drafts, 1);
  assert.equal(result.first.unknownPicks, 3);
  assert.deepEqual(result.first.positions[2], { games: 0, phases: [0, 0, 0] });
  assert.deepEqual(result.first.positions[3], { games: 1, phases: [0, 1, 0] });
  assert.equal(read([match], lineup.slice(0, 2)).games, 0, 'Two players cannot establish team habits');
});

test('missing, duplicate, incomplete or pick-only draft order cannot fabricate phase statistics', () => {
  const variants = [
    match => { match.draft = []; },
    match => { match.draft = match.draft.filter(row => row.isPick); },
    match => { delete match.draft[0].draftOrder; },
    match => { match.draft[1].draftOrder = match.draft[0].draftOrder; },
    match => { match.draft.splice(2, 1); },
    match => { match.draft.pop(); },
    match => { match.draft[1].heroId = match.draft[0].heroId; },
    match => { match.draft[0].side = 2; },
    match => { match.draft[0].isPick = '0'; },
  ];
  for (const mutate of variants) {
    const match = game(); mutate(match);
    const result = read([match]);
    assert.equal(result.games, 1);
    assert.equal(result.excludedDrafts, 1);
    assert.equal(result.first.drafts + result.second.drafts, 0);
  }
});

test('historical three-phase formats use ban boundaries rather than the current CM schedule', () => {
  const match = game();
  const actions = ['AB', 'BB', 'AP', 'BP', 'BP', 'AP', 'AB', 'BB', 'BP', 'AP', 'AP', 'BP', 'AB', 'BB', 'AP', 'BP'];
  const counters = [0, 0];
  match.draft = actions.map((action, i) => {
    const side = action[0] === 'A' ? 0 : 1, isPick = Number(action[1] === 'P');
    return { side, isPick, draftOrder: i + 1, heroId: isPick ? ++counters[side] + side * 5 : 20 + i };
  });
  const result = read([match]);
  assert.equal(result.first.drafts, 1);
  assert.deepEqual(result.first.positions[2].phases, [1, 0, 0]);
  assert.deepEqual(result.first.positions[3].phases, [0, 1, 0]);
  assert.deepEqual(result.first.positions[5].phases, [0, 0, 1]);
});

test('a pick with ambiguous player ownership stays unmapped rather than guessing its position', () => {
  const match = game();
  match.players[1].HeroId = 1;
  const result = read([match]);
  assert.equal(result.first.unknownPicks, 2);
  assert.equal(result.first.positions[1].games, 0);
  assert.equal(result.first.positions[2].games, 0);
  assert.equal(result.first.positions[3].games, 1);
});
