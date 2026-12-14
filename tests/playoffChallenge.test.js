import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {playoffFixture} from './helpers/playoffFixture.js';
import {createPlayoffRouter} from '../routes/playoffRoutes.js';
import {playoffMatches,resolvePlayoffProgression} from '../shared/playoffBracket.js';
import {challengeResults,challengeScore,projectChallengePicks,snapshotChallengeBracket} from '../shared/bracketChallenge.js';
import {ensureBracketChallengeSchema,publishBracketChallenge,readBracketChallenge,saveBracketChallengeEntry} from '../config/bracketChallengeStore.js';
import {observeLeagueMatches} from '../config/matchResults.js';
import {readPlayoffBracket} from '../config/playoffBracketAdmin.js';

const opening='2026-12-11T17:00:00.000Z',deadline='2026-12-11T18:00',closing='2026-12-11T23:00:00.000Z';
const audit=()=>{};
function challengeFixture(t) {
  const f=playoffFixture();
  t.after(f.close);
  ensureBracketChallengeSchema(f.db);
  const official=f.save(f.bracket);
  const open=(localDeadline=deadline)=>publishBracketChallenge(f.db,100,{localDeadline,revision:official.revision},audit,()=>new Date(opening));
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

test('deadline uses Eastern time, entry revisions guard concurrent updates, ranks tie, and corrections rescore',t=>{
  const f=challengeFixture(t);
  assert.equal(f.read(1001).challenge,null);
  assert.throws(()=>f.open('2027-03-14T02:30'),/unambiguous Eastern/);
  assert.equal(f.open().challenge.closesAt,closing);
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
  assert.throws(()=>f.saveEntry(1001,{'ub-r1-m1':4},2,closing),/Entries are locked/);
  assert.equal(f.read(1001,closing).challenge.lockedAt,closing);
  assert.throws(()=>f.open('2026-12-12T18:00'),/locked/);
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
  // Keep the HTTP case independent of the execution host's current date.
  assert.equal((await write('/admin/playoffChallenge','POST',{leagueId:100,localDeadline:'2099-12-11T18:00',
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
});
