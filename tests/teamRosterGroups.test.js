import test from 'node:test';
import assert from 'node:assert/strict';
import {teamRosterGroups} from '../client/src/utils/rosterDisplayMembers.js';

const roster = {
  Source: 'signup',
  players: [1,2,3,4,5].map((PlayerId,Slot) => ({PlayerId,Slot})),
  SlotOrder: [2,0,4,1,3],
};
const players = [9,1,'3',4,2,8].map(PlayerId => ({PlayerId,GamesPlayed: 3}));

test('saved slots take precedence over games played and include members without games', () => {
  const {members,standIns} = teamRosterGroups(roster,players);
  assert.deepEqual(members.map(p=>p.PlayerId), [3,1,5,2,4]);
  assert.equal(members[0].GamesPlayed, 3);
  assert.equal(members[2].GamesPlayed, 0);
  assert.deepEqual(standIns, [players[0],players[5]]);
});

test('pending slots stay in the roster and an empty stand-in list stays empty', () => {
  const pending = {...roster, players:roster.players.slice(0,4), pendingSlots:[{Slot:4}]};
  const {members,standIns} = teamRosterGroups(pending,players.slice(1,5));
  assert.deepEqual(members[2], {Slot:4,pending:true});
  assert.deepEqual(standIns, []);
});

test('without a saved roster the directory keeps every player and the profile keeps its match lineup', () => {
  assert.deepEqual(teamRosterGroups(null,players), {members:players, standIns:[]});
  const lineup = {Source:'match_lineup', players:players.slice(0,5)};
  assert.deepEqual(teamRosterGroups(lineup,players), {members:lineup.players, standIns:[]});
});

test('historical rosters keep game counts and other players available', () => {
  for (const Source of ['generated','corrected','championship']) {
    const {members,standIns} = teamRosterGroups({...roster,Source},players);
    assert.equal(members.length,5);
    assert.equal(members[0].GamesPlayed,3);
    assert.deepEqual(standIns,[players[0],players[5]]);
  }
});
