import test from 'node:test';
import assert from 'node:assert/strict';
import {playoffFixture} from './helpers/playoffFixture.js';
import {createPlayoffRouter} from '../routes/playoffRoutes.js';
import {readPlayoffBracket} from '../config/playoffBracketAdmin.js';
import {ensureBracketChallengeSchema,readBracketChallenge,saveBracketChallengeEntry,closeBracketChallenge} from '../config/bracketChallengeStore.js';
import {observeLeagueMatches} from '../config/matchResults.js';
import {projectChallengePicks,snapshotChallengeBracket} from '../shared/bracketChallenge.js';

const league=20285;
const editable=['lb-r4-m1','lb-r4-m2','lb-r5-m1','lb-r6-m1','gf-m1'];
const locked='2026-12-18T00:38:58.864Z';

function fill(board,choices={},slot=0) {
  const picks={...choices};
  while(true) {
    const next=projectChallengePicks(board,picks).matches.find(match=>!match.winner&&match.teams.every(Boolean));
    if(!next)return picks;
    picks[next.id]=next.teams[slot].id;
  }
}

function fixture(t) {
  const f=playoffFixture(8),{db}=f;
  t.after(f.close);
  for(const match of [...f.bracket.upperBracket[0].matches,...f.bracket.lowerBracket[0].matches])match.team1Score=2;
  const corrected=f.save(f.bracket).playoffBracket;
  const old=structuredClone(corrected);
  old.upperBracket[1].matches.forEach((match,index)=>{match.loserTo=editable[index];});
  db.prepare("INSERT INTO LeagueInfo VALUES(?,'Season 22',1)").run(league);
  const store=bracket=>db.prepare('INSERT OR REPLACE INTO PlayoffBracket VALUES(?,?)').run(league,JSON.stringify(bracket));
  store(old);
  ensureBracketChallengeSchema(db);
  const board=snapshotChallengeBracket(old);
  db.prepare('INSERT INTO PlayoffChallenges(LeagueId,BracketJson,PublishedAtUtc,LockedAtUtc) VALUES(?,?,?,?)')
    .run(league,JSON.stringify(board),'2026-12-15',locked);
  const first=fill(board),both=fill(board,{},1);
  const mixed=fill(board,{...Object.fromEntries(Object.entries(first).filter(([id])=>!editable.includes(id))),
    [editable[0]]:projectChallengePicks(board,first).matches.find(m=>m.id===editable[0]).teams[1].id});
  for(const [i,picks] of [first,both,mixed].entries())
    db.prepare("INSERT INTO PlayoffChallengeEntries(LeagueId,PlayerId,PlayerName,PicksJson) VALUES(?,?,'Test',?)")
      .run(league,i+1,JSON.stringify(picks));
  const start=()=>createPlayoffRouter({db,activeLeague:()=>league});
  const read=(id=1)=>readBracketChallenge(db,league,id);
  const save=(picks,revision=2,id=1)=>saveBracketChallengeEntry(db,league,id,'Test',{picks,revision});
  return {db,old,corrected,first,both,mixed,store,start,read,save};
}

test('Season 22 startup crosses only the two saved paths and preserves earlier picks, scores and original submissions',t=>{
  const f=fixture(t),previous=f.read();
  f.start();f.start();
  assert.deepEqual(readPlayoffBracket(f.db,league).playoffBracket,f.corrected);
  const data=f.read();
  assert.deepEqual(data.bracket,JSON.parse(JSON.stringify(snapshotChallengeBracket(f.corrected))));
  assert.equal(data.challenge.lockedAt,locked);
  assert.deepEqual(data.challenge.editableMatchIds,editable);
  assert.deepEqual(data.standings,previous.standings);
  assert.deepEqual(data.own.picks,f.first);
  assert.equal(data.own.revision,2);
  const swapped=f.read(2).own.picks;
  assert.deepEqual(swapped,{...f.both,[editable[0]]:f.both[editable[1]],[editable[1]]:f.both[editable[0]]});
  const mixed=f.read(3).own.picks;
  assert.equal(mixed[editable[0]],undefined);
  assert.equal(mixed[editable[1]],f.mixed[editable[1]]);
  for(const [id,pick] of Object.entries(f.mixed))if(!editable.includes(id))assert.equal(mixed[id],pick);
  const backup=f.db.prepare('SELECT * FROM PlayoffChallengeCorrections').get();
  assert.deepEqual(JSON.parse(backup.OriginalBracketJson),previous.bracket);
  assert.deepEqual(JSON.parse(backup.OriginalEntriesJson).map(entry=>JSON.parse(entry.PicksJson)),[f.first,f.both,f.mixed]);
});

test('only existing entrants may revise the last five matches and admin closure survives restart',t=>{
  const f=fixture(t);f.start();
  const {bracket,own}=f.read();
  const fixed=Object.fromEntries(Object.entries(own.picks).filter(([id])=>!editable.includes(id)));
  const revised=fill(bracket,fixed,1);
  for(const id of editable)assert.notEqual(revised[id],own.picks[id]);
  assert.throws(()=>f.save(revised,0,4),/existing entrants/);
  assert.throws(()=>f.save(revised,1),/saved entry changed/);
  assert.throws(()=>f.save({...revised,'ub-r3-m1':999}),/Only LB11/);
  assert.throws(()=>f.save({}),/Only LB11/);
  assert.throws(()=>f.save({...revised,'gf-m1':999}),/reaches each selected/);
  assert.deepEqual(f.save(revised).own.picks,revised);
  assert.equal(f.read(2).own.revision,2);
  closeBracketChallenge(f.db,league,()=>{});
  f.start();
  assert.equal(f.read().challenge.editableMatchIds,undefined);
  assert.throws(()=>f.save(revised,3),/locked/);
});

for(const index of [0,1])test(`LB${11+index} starting closes all edits without waiting for the first result`,t=>{
  const f=fixture(t);f.start();
  f.db.prepare('INSERT INTO LeagueStageBoundaries VALUES(?,80,90)').run(league);
  const official=readPlayoffBracket(f.db,league).playoffBracket;
  Object.assign(official.lowerBracket[3].matches[index],{team1Id:12,team2Id:3});
  f.store(official);
  observeLeagueMatches(f.db,league,[{MatchId:91,RadiantTeamId:1,DireTeamId:4}]);
  assert.deepEqual(f.read().challenge.editableMatchIds,editable);
  observeLeagueMatches(f.db,league,[{MatchId:92,RadiantTeamId:3,DireTeamId:12}]);
  assert.ok(f.db.prepare('SELECT ClosedAtUtc FROM PlayoffChallengeCorrections').get().ClosedAtUtc);
  assert.throws(()=>f.save(f.first),/locked/);
  assert.equal(f.read().challenge.editableMatchIds,undefined);
});

test('played or populated drops block the migration, and manual scoring closes a pending correction',t=>{
  const f=fixture(t);
  const occupied=structuredClone(f.old);
  occupied.lowerBracket[3].matches[0].team2Id=1;
  f.store(occupied);f.start();
  assert.equal(f.read().challenge.editableMatchIds,undefined);
  assert.equal(f.read().own.revision,1);
  f.store(f.old);f.start();
  const played=structuredClone(f.corrected);
  played.lowerBracket[3].matches[1].team1Score=1;
  f.store(played);
  assert.throws(()=>f.save(f.first),/locked/);
  f.store(f.corrected);
  assert.equal(f.read().challenge.editableMatchIds,undefined);
});
