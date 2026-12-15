import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {playoffFixture} from './helpers/playoffFixture.js';
import {createPlayoffRouter} from '../routes/playoffRoutes.js';
import {playoffMatches,resolvePlayoffProgression} from '../shared/playoffBracket.js';
import {challengeResults,challengeScore,projectChallengePicks,snapshotChallengeBracket} from '../shared/bracketChallenge.js';
import {closeBracketChallenge,ensureBracketChallengeSchema,publishBracketChallenge,readBracketChallenge,saveBracketChallengeEntry} from '../config/bracketChallengeStore.js';
import {observeLeagueMatches} from '../config/matchResults.js';
import {readPlayoffBracket} from '../config/playoffBracketAdmin.js';
import {ScheduleStore} from '../betting/scheduleStore.js';

const opening='2026-12-11T17:00:00.000Z',closing='2026-12-11T23:00:00.000Z';
const audit=()=>{};
function challengeFixture(t) {
  const f=playoffFixture();
  t.after(f.close);
  ensureBracketChallengeSchema(f.db);
  const official=f.save(f.bracket);
  const open=()=>publishBracketChallenge(f.db,100,{revision:official.revision},audit,()=>new Date(opening));
  const read=(playerId,now=opening)=>readBracketChallenge(f.db,100,playerId,null,new Date(now));
  const save=(playerId,picks,revision=0,now=opening)=>saveBracketChallengeEntry(f.db,100,playerId,`Player ${playerId}`,{picks,revision},()=>new Date(now));
  return {...f,official,open,read,saveEntry:save};
}

test('predicted winners and losers advance along the official paths and invalidate only affected picks',t=>{
  const f=challengeFixture(t),bracket=f.official.playoffBracket;
  const board=snapshotChallengeBracket(bracket);
  const choices={'ub-r1-m1':1,'ub-r1-m2':2,'ub-r2-m1':1,'lb-r1-m1':5,'lb-r2-m1':5};
  const projection=projectChallengePicks(board,choices);
  assert.deepEqual(projection.matches.find(match=>match.id==='ub-r2-m1').teams.map(team=>team.id),[1,2]);
  assert.deepEqual(projection.matches.find(match=>match.id==='lb-r2-m1').teams.map(team=>team.id),[5,4]);
  const changed=projectChallengePicks(board,{...projection.picks,'ub-r1-m1':4});
  assert.equal(changed.picks['ub-r2-m1'],undefined);
  assert.equal(changed.picks['lb-r2-m1'],5);
  assert.deepEqual(changed.matches.find(match=>match.id==='lb-r2-m1').teams.map(team=>team.id),[5,1]);
});

test('a winner scores in the same slot despite a different predicted opponent and the grand final is worth three',t=>{
  const f=challengeFixture(t),board=snapshotChallengeBracket(f.official.playoffBracket);
  const picks={};
  while(true) {
    const next=projectChallengePicks(board,picks).matches.find(match=>match.teams.every(Boolean)&&!match.winner);
    if(!next)break;
    picks[next.id]=next.teams[0].id;
  }
  const final=board.grandFinals[0].id;
  let official=structuredClone(f.official.playoffBracket);
  official.upperBracket[0].matches[1].team2Score=2;
  for(const match of projectChallengePicks(board,picks).matches) {
    const resolved=playoffMatches(official).find(item=>item.id===match.id);
    if(resolved.team1Score||resolved.team2Score)continue;
    resolved.team1Score=resolved.bestOf===5?3:2;
    official=resolvePlayoffProgression(official).bracket;
  }
  assert.equal(playoffMatches(official).find(match=>match.id==='ub-r2-m1').team2Id,3);
  const results=challengeResults(official);
  assert.equal(results['ub-r2-m1'].teamId,picks['ub-r2-m1']);
  assert.equal(challengeScore({'ub-r2-m1':1,[final]:results[final].teamId},results),4);
  assert.equal(challengeResults(official,{[final]:{seriesStatus:'needs_review'}})[final],undefined);
});

test('manual close protects privacy, prevents further edits and publishes tied standings that can rescore',t=>{
  const f=challengeFixture(t);
  assert.equal(f.read(1001).challenge,null);
  assert.deepEqual(f.open().challenge,{publishedAt:opening,lockedAt:null});
  const swapped=structuredClone(f.official.playoffBracket);
  const first=swapped.upperBracket[0].matches[0];
  [first.team1Id,first.team2Id]=[first.team2Id,first.team1Id];
  assert.throws(()=>f.save(swapped),/fixed once the Bracket Challenge opens/);
  assert.throws(()=>f.saveEntry(1001,{'ub-r2-m1':1}),/reaches each selected series/);
  const own=f.saveEntry(1001,{'ub-r1-m1':1}).own;
  assert.equal(f.read(1002).own,null);
  assert.equal(f.read(1002).standings,undefined);
  assert.throws(()=>readBracketChallenge(f.db,100,1002,own.id,new Date(opening)),/private until/);
  assert.throws(()=>f.saveEntry(1001,{'ub-r1-m1':4}),/saved entry changed/);
  f.saveEntry(1001,{'ub-r1-m1':1,'ub-r1-m2':2},own.revision);
  f.saveEntry(1002,{'ub-r1-m1':1});
  f.saveEntry(1003,{'ub-r1-m1':4});
  assert.equal(f.read(1001,closing).challenge.lockedAt,null,'Elapsed time alone never closes entries');
  let audited=0;
  const close=at=>closeBracketChallenge(f.db,100,()=>audited++,()=>new Date(at));
  assert.equal(close(closing).challenge.lockedAt,closing);
  assert.equal(close('2026-12-12T00:00:00.000Z').challenge.lockedAt,closing);
  assert.equal(audited,1);
  assert.throws(()=>f.saveEntry(1001,{'ub-r1-m1':4},2,closing),/Entries are locked/);
  assert.equal(f.read(1001,closing).challenge.lockedAt,closing);
  assert.throws(()=>f.open(),/locked/);
  const result=structuredClone(f.official.playoffBracket);
  result.upperBracket[0].matches[0].team1Score=2;
  let saved=f.save(result);
  const ranks=()=>f.read(null,closing).standings.map(({rank,points})=>[rank,points]);
  assert.deepEqual(ranks(),[[1,1],[1,1],[3,0]]);
  const edited=saved.playoffBracket.upperBracket[0].matches[0];
  edited.team1Score=0;edited.team2Score=2;
  saved=f.save(saved.playoffBracket);
  assert.deepEqual(ranks(),[[1,1],[2,0],[2,0]]);
  const revealed=readBracketChallenge(f.db,100,null,own.id,new Date(closing));
  assert.equal(revealed.entry.picks['ub-r1-m1'],1);
});

test('legacy deadlines are removed while existing entries and saved locks are retained',t=>{
  const f=challengeFixture(t);
  f.open();
  f.saveEntry(1001,{'ub-r1-m1':1});
  f.db.exec(`ALTER TABLE PlayoffChallenges ADD COLUMN ClosesAtUtc TEXT NOT NULL DEFAULT '${closing}';
    INSERT INTO PlayoffChallenges(LeagueId,BracketJson,PublishedAtUtc,ClosesAtUtc,LockedAtUtc)
      SELECT 101,BracketJson,PublishedAtUtc,ClosesAtUtc,ClosesAtUtc FROM PlayoffChallenges WHERE LeagueId=100;`);
  ensureBracketChallengeSchema(f.db);
  const after='2026-12-12T01:00:00.000Z';
  const current=f.read(1001,after);
  assert.equal(current.challenge.lockedAt,null);
  assert.deepEqual(current.own.picks,{'ub-r1-m1':1});
  assert.equal(f.db.prepare('SELECT LockedAtUtc FROM PlayoffChallenges WHERE LeagueId=101').get().LockedAtUtc,closing);
  assert.doesNotThrow(()=>f.saveEntry(1001,{'ub-r1-m1':4},1,after));
});

test('a scheduled kickoff can pass without locking until playoff play is recorded',t=>{
  const f=challengeFixture(t),schedules=new ScheduleStore(f.db);
  f.db.exec(`INSERT INTO LeagueSeasons(SeasonId,LeagueName,Status,ExternalLeagueId,CreatedAt,UpdatedAt)
    VALUES(1,'Active','active',100,'2026-12-01','2026-12-01');
    INSERT INTO SeasonTeams(TeamSubmissionId,SeasonId,TeamName,ExternalTeamId,SubmittedAt,UpdatedAt)
    VALUES(11,1,'Team 1',1,'2026-12-01','2026-12-01'),(12,1,'Team 4',4,'2026-12-01','2026-12-01');`);
  const fixture=schedules.save(1,{team1Key:11,team2Key:12,stage:'playoff',bestOf:3,scheduledStartUtc:closing});
  f.open();
  const playedAt='2026-12-12T01:00:00.000Z';
  assert.equal(f.read(null,playedAt).challenge.lockedAt,null);
  f.db.prepare("UPDATE ScheduledEvents SET Status='started',StartedAtUtc=? WHERE EventId=?").run(playedAt,fixture.EventId);
  assert.equal(f.read(null,playedAt).challenge.lockedAt,playedAt);
});

test('the live poller locks on the first playoff match and ignores a late tiebreaker snapshot',t=>{
  const f=challengeFixture(t);
  f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,80,90)');
  f.open();
  const now=new Date('2026-12-11T20:00:00.000Z');
  const live={MatchId:90,RadiantTeamId:1,DireTeamId:4,GameDuration:10};
  observeLeagueMatches(f.db,100,[live],now);
  assert.equal(f.read(null,now).challenge.lockedAt,null);
  observeLeagueMatches(f.db,100,[{...live,MatchId:91}],now);
  f.db.exec('DELETE FROM TrackedLeagueMatches; DELETE FROM SeriesLifecycle; DELETE FROM SeriesInfo;');
  assert.equal(f.read(null,now).challenge.lockedAt,now.toISOString());
  assert.throws(()=>f.saveEntry(1001,{'ub-r1-m1':1},0,now),/Entries are locked/);
});

test('challenge routes enforce Steam identity, admin access, private caching and per-league entries',async t=>{
  const f=challengeFixture(t),app=express();
  app.use(express.json());
  app.use('/admin',(req,res,next)=>req.get('x-admin')==='yes'?next():res.sendStatus(403));
  app.use((req,res,next)=>{
    const account=req.get('x-steam-account');
    if(account) {
      req.isAuthenticated=()=>true;
      req.user={id:String(76561197960265728n+BigInt(account)),displayName:`Player ${account}`};
    }
    next();
  });
  app.use(createPlayoffRouter({db:f.db,activeLeague:()=>100}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const base=`http://127.0.0.1:${server.address().port}`;
  const route='/playoffChallenge/100';
  const write=(path,method,body,headers={})=>fetch(base+path,{method,headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  assert.equal((await write('/admin/playoffChallenge','POST',{})).status,403);
  const closePath='/admin/playoffChallenge/close';
  assert.equal((await write(closePath,'POST',{leagueId:100},{'x-admin':'yes'})).status,409);
  assert.equal((await write('/admin/playoffChallenge','POST',{leagueId:100,
    revision:readPlayoffBracket(f.db,100).revision},{'x-admin':'yes'})).status,200);
  const payload={picks:{'ub-r1-m1':1},revision:0,playerId:1002};
  assert.equal((await write(route+'/entry','PUT',payload)).status,401);
  const saved=await (await write(route+'/entry','PUT',payload,{'x-steam-account':'1001'})).json();
  assert.equal(saved.own.name,'Player 1001');
  const guest=await fetch(base+route);
  assert.equal(guest.headers.get('cache-control'),'private, no-store');
  assert.equal((await guest.json()).own,null);
  assert.equal((await fetch(base+route+'?entryId='+saved.own.id)).status,403);
  assert.equal((await (await fetch(base+'/playoffChallenge/101')).json()).challenge,null);
  assert.equal((await write(closePath,'POST',{leagueId:100})).status,403);
  assert.equal((await write(closePath,'POST',{leagueId:101},{'x-admin':'yes'})).status,409);
  const closed=await write(closePath,'POST',{leagueId:100},{'x-admin':'yes'});
  assert.equal(closed.status,200);
  assert.ok((await closed.json()).challenge.lockedAt);
  assert.equal((await write(route+'/entry','PUT',payload,{'x-steam-account':'1001'})).status,409);
  assert.equal((await fetch(base+route+'?entryId='+saved.own.id)).status,200);
});
