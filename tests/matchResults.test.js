import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {readFileSync} from 'node:fs';
import {ensureMatchResultsSchema} from '../config/matchResultsSchema.js';
import {observeLeagueMatches,enqueueLeagueMatch,claimResultJob,processResultJob,runResultBatch,resultWorkerPollDelay,nightlyMatchCandidates} from '../config/matchResults.js';
import {acquireResultsWorker,releaseResultsWorker,nightlyOwnsResults,withNightlyResultsOwnership} from '../config/matchResultsOwnership.js';
import {importLeagueMatch,enrichLeagueMatch} from '../config/importLeagueMatch.js';
import {refreshSeriesLifecycle,seriesFormat,advanceCompletedPlayoffSeries,stageForLeagueMatch,closeNightlySeries,repairPlayoffSeriesStage} from '../config/seriesLifecycle.js';
import {verifiedFixtureGames} from '../betting/engine.js';
import {reserveOpenDotaRequest,fetchOpenDota} from '../config/openDotaClient.js';
import {groupLiveSeries} from '../config/liveSeries.js';
import {ScheduleStore} from '../betting/scheduleStore.js';
import {reconcilePlayoffMatchups} from '../config/playoffMatchupRepair.js';
import {historicalSourceFingerprint} from '../betting/historicalPricing.js';
import express from 'express';
import {createAdminMatchRouter} from '../routes/adminMatchRoutes.js';
import {deleteMatchRecords} from '../config/matchMaintenance.js';
import {updateMatchRecord} from '../config/matchRecordAdmin.js';
import {readGameplaySnapshot} from '../config/warehouseIngestion.js';

const start=new Date('2026-11-09T01:00:00Z');
function fixture() {
  const db=new Database(':memory:');
  db.exec(readFileSync(new URL('../scripts/db/ladsData.schema.sql',import.meta.url),'utf8'));
  db.exec('CREATE TABLE GroupResultOverrides(LeagueId INTEGER,GroupId INTEGER,TeamA INTEGER,TeamB INTEGER,WinsA INTEGER,WinsB INTEGER,BaseWinsA INTEGER,BaseWinsB INTEGER)');
  db.exec('CREATE TABLE LeagueTeamNames(LeagueId INTEGER,TeamId INTEGER,DisplayName TEXT,PRIMARY KEY(LeagueId,TeamId))');
  db.exec(`INSERT INTO LeagueInfo VALUES(100,'Current',1);
    INSERT INTO LeagueSeasons(SeasonId,LeagueName,Status,ExternalLeagueId,CreatedAt,UpdatedAt) VALUES(1,'Current','active',100,'2026-10-01','2026-10-01');
    INSERT INTO SeasonTeams(TeamSubmissionId,SeasonId,TeamName,ExternalTeamId,SubmittedAt,UpdatedAt) VALUES(11,1,'Signup A',1001,'2026-10-01','2026-10-01'),(12,1,'Signup B',1002,'2026-10-01','2026-10-01');
    INSERT INTO TeamInfo VALUES(1001,'Different Dota name A'),(1002,'Different Dota name B');`);
  db.exec("INSERT INTO GroupNames(LeagueId,GroupId,GroupName) VALUES(100,1,'Moon');INSERT INTO LeagueGroups(LeagueId,TeamId,GroupId) VALUES(100,1001,1),(100,1002,1)");
  for(let i=1;i<=10;i++)db.prepare('INSERT INTO HeroInfo VALUES(?,?)').run(i,'Hero '+i);
  const schedules=new ScheduleStore(db);ensureMatchResultsSchema(db);
  return {db,schedules,close:()=>db.close()};
}
function payload(id=1,{offset=0,swap=false,complete=false}={}) {
  return {match_id:id,leagueid:100,radiant_team_id:swap?1002:1001,dire_team_id:swap?1001:1002,
    start_time:start.getTime()/1000+offset,duration:1800,radiant_win:true,radiant_score:20,dire_score:10,
    ...(complete?{version:22,radiant_gold_adv:[0,100],radiant_xp_adv:[0,100],objectives:[],teamfights:[]}:{}),
    players:Array.from({length:10},(_,i)=>({account_id:i+1,hero_id:i+1,player_slot:i<5?i:128+i-5,
      kills:2,deaths:1,assists:3,last_hits:100,gold_per_min:500,xp_per_min:600,net_worth:10000,
      hero_damage:5000,hero_healing:0,tower_damage:100,
      ...(complete?{times:[0,60],gold_t:[0,100],xp_t:[0,100],lh_t:[0,2],purchase_log:[]}:{} )}))};
}
function queued(f,id=1,options={}) {
  const data=payload(id,options);enqueueLeagueMatch(f.db,id,100,{stage:'g',teamRad:data.radiant_team_id,teamDire:data.dire_team_id,startedAt:new Date(data.start_time*1000).toISOString(),now:start});
  return f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=?').get(id);
}

test('manual admin series assignment completes its fixture and queues fresh betting inputs',()=>{
  const f=fixture();try{
    const event=f.schedules.save(1,{team1Key:11,team2Key:12,stage:'regular',bestOf:2,scheduledStartUtc:start.toISOString()});
    const first=importLeagueMatch(f.db,payload(),queued(f),start);
    const bad={...payload(2,{offset:7200}),radiant_team_id:9999};
    enqueueLeagueMatch(f.db,2,100,{stage:'g',teamRad:9999,teamDire:1002,startedAt:new Date(bad.start_time*1000).toISOString(),now:start});
    const job=f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=2').get();
    const second=importLeagueMatch(f.db,bad,job,start);
    assert.notEqual(second.seriesId,first.seriesId);
    // The reference series was created on a different day by a delayed import.
    f.db.prepare("UPDATE SeriesInfo SET DateCreated='2026-11-10' WHERE SeriesId=?").run(first.seriesId);
    const revision=f.db.prepare('SELECT Revision FROM MatchResultsState WHERE Id=1').get().Revision;
    const refresh=f.db.prepare('SELECT RequestedRevision FROM BettingRefreshState WHERE Id=1').get().RequestedRevision;
    const corrected=updateMatchRecord(f.db,{matchId:2,teamRad:1001,teamDire:1002,winnerId:1001,originalTeamRad:9999,originalTeamDire:1002,
      leagueId:100,originalSeriesId:second.seriesId,seriesId:first.seriesId});
    assert.equal(corrected.seriesId,first.seriesId);
    const state=refreshSeriesLifecycle(f.db,first.seriesId);
    assert.equal(state.Status,'completed');assert.equal(state.games.length,2);
    assert.deepEqual(f.db.prepare('SELECT SeriesId,EventId,TeamRad,TeamDire,LastError FROM TrackedLeagueMatches WHERE MatchId=2').get(),
      {SeriesId:first.seriesId,EventId:event.EventId,TeamRad:1001,TeamDire:1002,LastError:null});
    const inputs={season:{LeagueId:100},teams:[{TeamSubmissionId:11,TeamId:1001},{TeamSubmissionId:12,TeamId:1002}],
      games:f.db.prepare(`SELECT m.MatchId,s.SeriesId,m.WinnerId WinnerTeamId,m.Duration DurationSeconds,l.DatePlayed StartedAtUtc,
        'regular' Stage FROM MatchTeam m JOIN SeriesMatch s USING(MatchId) JOIN MatchLeague l USING(MatchId)`).all()};
    assert.equal(verifiedFixtureGames(f.db,inputs,f.schedules.get(event.EventId)).games.length,2);
    assert.equal(f.db.prepare('SELECT RequestedRevision FROM BettingRefreshState WHERE Id=1').get().RequestedRevision,refresh+1);
    assert.equal(f.db.prepare('SELECT AnalyticsRequestedRevision FROM BettingRefreshState WHERE Id=1').get().AnalyticsRequestedRevision,refresh+1);
    assert.equal(f.db.prepare('SELECT Revision FROM MatchResultsState WHERE Id=1').get().Revision,revision+1);
  }finally{f.close();}
});
test('healthy disappearance grace, return to live, disabled processing and restart-safe claims',()=>{
  const f=fixture();try {
    const m={MatchId:1,RadiantTeamId:1001,DireTeamId:1002,GameDuration:100};
    observeLeagueMatches(f.db,100,[m],start);
    observeLeagueMatches(f.db,100,[],new Date(+start+1000));
    observeLeagueMatches(f.db,100,[],new Date(+start+120000));
    assert.equal(f.db.prepare('SELECT ResultStatus FROM TrackedLeagueMatches').get().ResultStatus,'live');
    observeLeagueMatches(f.db,100,[],new Date(+start+122000));
    assert.equal(claimResultJob(f.db,'disabled',new Date(+start+122000)),null);
    f.db.exec('UPDATE MatchResultsSettings SET Enabled=1');
    assert.equal(claimResultJob(f.db,'one',new Date(+start+122000)).MatchId,1);
    assert.equal(claimResultJob(f.db,'two',new Date(+start+122000)),null);
    assert.equal(claimResultJob(f.db,'restarted',new Date(+start+243000)).MatchId,1);
    observeLeagueMatches(f.db,100,[m],new Date(+start+244000));
    assert.equal(claimResultJob(f.db,'three',new Date(+start+245000)),null);
  }finally{f.close();}
});
test('the worker stays idle without games, wakes for live activity, and returns to idle after work completes',async()=>{
  const f=fixture();try {
    let requests=0;
    const fetchImpl=async()=>{requests++;return {ok:true,json:async()=>payload(1,{complete:true})};};
    f.db.exec('UPDATE MatchResultsSettings SET Enabled=1');
    assert.equal(resultWorkerPollDelay(f.db,start),60000);
    assert.deepEqual(await runResultBatch(f.db,{now:()=>start,fetchImpl}),[]);
    assert.equal(requests,0,'An empty queue must not call OpenDota');
    const live={MatchId:1,RadiantTeamId:1001,DireTeamId:1002,GameDuration:100};
    observeLeagueMatches(f.db,100,[live],start);
    assert.equal(resultWorkerPollDelay(f.db,start),15000);
    observeLeagueMatches(f.db,100,[],new Date(+start+1000));
    const ended=new Date(+start+122000);
    observeLeagueMatches(f.db,100,[],ended);
    await runResultBatch(f.db,{now:()=>ended,fetchImpl});
    assert.equal(requests,1);
    assert.equal(resultWorkerPollDelay(f.db,ended),15000,'Derived updates must finish before idling');
    f.db.exec('UPDATE BettingRefreshState SET CompletedRevision=RequestedRevision;UPDATE MatchResultsState SET DerivedRevision=Revision');
    assert.equal(resultWorkerPollDelay(f.db,ended),60000);
    f.db.prepare("UPDATE TrackedLeagueMatches SET EnrichmentStatus='partial',NextAttemptAt=?").run(new Date(+ended+3600000).toISOString());
    assert.equal(resultWorkerPollDelay(f.db,ended),60000,'Replay backoff must not keep fast polling active');
    assert.equal(resultWorkerPollDelay(f.db,new Date(+ended+3600000)),15000);
    f.db.exec('UPDATE MatchResultsSettings SET Enabled=0');
    assert.equal(resultWorkerPollDelay(f.db,new Date(+ended+3600000)),60000);
    enqueueLeagueMatch(f.db,1,100,{force:true,now:ended});
    assert.equal(resultWorkerPollDelay(f.db,ended),15000,'An explicit admin retry also wakes processing');
  }finally{f.close();}
});

test('nightly drains the active worker, takes permanent cleanup ownership, and leaves new live games eligible',async()=>{
  const f=fixture();try {
    f.db.exec('UPDATE MatchResultsSettings SET Enabled=1');
    const one={MatchId:1,RadiantTeamId:1001,DireTeamId:1002,GameDuration:100};
    const crossing={...one,MatchId:3};
    observeLeagueMatches(f.db,100,[one,crossing],start);
    observeLeagueMatches(f.db,100,[crossing],new Date(+start+1000));
    let at=new Date(+start+122000);
    observeLeagueMatches(f.db,100,[crossing],at);
    assert.equal(acquireResultsWorker(f.db,'daytime',at),true);
    const job=claimResultJob(f.db,'daytime',at);assert.equal(job.MatchId,1);
    let drained=false;
    await withNightlyResultsOwnership(f.db,async()=>{
      assert.equal(drained,true);assert.equal(nightlyOwnsResults(f.db,at),true);
      assert.equal(acquireResultsWorker(f.db,'other-worker',at),false);
      assert.equal(claimResultJob(f.db,'automatic',at),null);
      assert.equal(resultWorkerPollDelay(f.db,at),60000);
      assert.equal(f.db.prepare('SELECT WorkerEligible FROM TrackedLeagueMatches WHERE MatchId=1').get().WorkerEligible,0);
      assert.equal(f.db.prepare('SELECT WorkerEligible FROM TrackedLeagueMatches WHERE MatchId=3').get().WorkerEligible,1);
      const results=await runResultBatch(f.db,{automatic:false,now:()=>at,fetchImpl:async()=>({ok:true,json:async()=>payload(1,{complete:true})})});
      assert.equal(results.length,1);assert.equal(results[0].enrichment,'ready');
    },{owner:'nightly',now:()=>at,wait:async()=>{
      assert.equal(nightlyOwnsResults(f.db,at),true);
      assert.equal(claimResultJob(f.db,'second-job',at),null,'A nightly request stops further daytime claims');
      await processResultJob(f.db,job,{owner:'daytime',now:()=>at,fetchImpl:async()=>({ok:true,json:async()=>payload()})});
      releaseResultsWorker(f.db,'daytime');drained=true;at=new Date(+at+1000);
    }});
    assert.equal(nightlyOwnsResults(f.db,at),false);
    assert.equal(f.db.prepare('SELECT Revision=DerivedRevision AS done FROM MatchResultsState').get().done,1);
    assert.equal(f.db.prepare('SELECT WorkerEligible FROM TrackedLeagueMatches WHERE MatchId=1').get().WorkerEligible,0);
    const newLive={...one,MatchId:4};
    observeLeagueMatches(f.db,100,[crossing,newLive],at);
    observeLeagueMatches(f.db,100,[crossing],new Date(+at+1000));
    at=new Date(+at+122000);observeLeagueMatches(f.db,100,[crossing],at);
    assert.equal(claimResultJob(f.db,'next-game',at).MatchId,4);
  }finally{f.close();}
});

test('a failed nightly releases its pause but leaves old cleanup to nightly or an explicit admin retry',async()=>{
  const f=fixture();try {
    f.db.exec('UPDATE MatchResultsSettings SET Enabled=1');
    enqueueLeagueMatch(f.db,1,100,{force:true,now:start});
    await assert.rejects(withNightlyResultsOwnership(f.db,async()=>{throw new Error('Nightly source unavailable');},{now:()=>start}),/source unavailable/);
    assert.equal(nightlyOwnsResults(f.db,start),false);
    assert.equal(acquireResultsWorker(f.db,'resumed',start),true);releaseResultsWorker(f.db,'resumed');
    let requests=0;
    assert.deepEqual(await runResultBatch(f.db,{now:()=>start,fetchImpl:async()=>{requests++;throw new Error('Unexpected API call');}}),[]);
    assert.equal(requests,0);
    enqueueLeagueMatch(f.db,1,100,{force:true,now:start});
    assert.equal(claimResultJob(f.db,'admin-retry',start).MatchId,1);
  }finally{f.close();}
});

test('nightly can recover an expired worker and stale responses cannot overwrite its replacement claim',async()=>{
  const f=fixture();try {
    f.db.exec('UPDATE MatchResultsSettings SET Enabled=1');
    enqueueLeagueMatch(f.db,1,100,{force:true,now:start});
    assert.equal(acquireResultsWorker(f.db,'crashed-worker',start),true);
    const old=claimResultJob(f.db,'crashed-worker',start);
    const at=new Date(+start+181000);
    await withNightlyResultsOwnership(f.db,async()=>{
      await assert.rejects(withNightlyResultsOwnership(f.db,async()=>assert.fail('Concurrent nightly must not run'),{now:()=>at}),/Another nightly run/);
      const replacement=claimResultJob(f.db,'nightly-import',at,{automatic:false});
      assert.equal(replacement.MatchId,1);
      const fetchImpl=async()=>({ok:true,json:async()=>payload(1,{complete:true})});
      assert.deepEqual(await processResultJob(f.db,old,{owner:'crashed-worker',now:()=>at,fetchImpl}),{deferred:true});
      assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchTeam').get().n,0);
      const result=await processResultJob(f.db,replacement,{owner:'nightly-import',now:()=>at,fetchImpl});
      assert.equal(result.imported,true);
    },{now:()=>at});
  }finally{f.close();}
});

test('two imported games share a stable series, survive side swaps and link by IDs despite different names',()=>{
  const f=fixture();try {
    const event=f.schedules.save(1,{team1Key:11,team2Key:12,stage:'regular',bestOf:2,scheduledStartUtc:start.toISOString()},null,new Date(+start-3600000));
    const one=queued(f);importLeagueMatch(f.db,payload(),one,start);
    const seriesId=f.db.prepare('SELECT SeriesId FROM TrackedLeagueMatches WHERE MatchId=1').get().SeriesId;
    assert.equal(f.schedules.get(event.EventId).SeriesId,seriesId);
    assert.equal(refreshSeriesLifecycle(f.db,seriesId).Status,'in_progress');
    assert.deepEqual(f.db.prepare('SELECT TeamId,Wins,Losses FROM LeagueStandings ORDER BY TeamId').all(),[{TeamId:1001,Wins:1,Losses:0},{TeamId:1002,Wins:0,Losses:1}]);
    const two=queued(f,2,{offset:3600,swap:true});importLeagueMatch(f.db,payload(2,{offset:3600,swap:true}),two,new Date(+start+6000000));
    const state=refreshSeriesLifecycle(f.db,seriesId);assert.equal(state.Status,'completed');
    assert.deepEqual([state.Team1Wins,state.Team2Wins],[1,1]);
    assert.ok(f.db.prepare('SELECT Wins,Losses FROM LeagueStandings').all().every(team=>team.Wins===1&&team.Losses===1));
    assert.ok(f.db.prepare('SELECT Score FROM Neustadtl').all().every(team=>team.Score===1));
    const revision=f.db.prepare('SELECT RequestedRevision FROM BettingRefreshState').get().RequestedRevision;
    importLeagueMatch(f.db,payload(),f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=1').get(),start);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer').get().n,20);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM SeriesMatch').get().n,2);
    assert.equal(f.db.prepare('SELECT RequestedRevision FROM BettingRefreshState').get().RequestedRevision,revision);
  }finally{f.close();}
});
test('basic result is usable before replay parsing, and later enrichment preserves the result',()=>{
  const f=fixture();try {
    const job=queued(f);importLeagueMatch(f.db,payload(),job,start);
    assert.equal(enrichLeagueMatch(f.db,payload(),job,start).status,'partial');
    const fingerprint=historicalSourceFingerprint(f.db),pending=f.db.prepare('SELECT RequestedRevision FROM BettingRefreshState').get().RequestedRevision;
    importLeagueMatch(f.db,payload(),f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=1').get(),new Date(+start+60000));
    assert.equal(enrichLeagueMatch(f.db,payload(),job,new Date(+start+60000)).unchanged,true);
    assert.equal(historicalSourceFingerprint(f.db),fingerprint,'Unchanged enrichment must not invalidate saved odds');
    assert.equal(f.db.prepare('SELECT RequestedRevision FROM BettingRefreshState').get().RequestedRevision,pending);
    assert.equal(enrichLeagueMatch(f.db,payload(1,{complete:true}),job,start).status,'ready');
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer').get().n,10);
    assert.equal(f.db.prepare('SELECT WinnerId FROM MatchTeam').get().WinnerId,1001);
    assert.equal(f.db.prepare('SELECT EnrichmentStatus FROM TrackedLeagueMatches').get().EnrichmentStatus,'ready');
  }finally{f.close();}
});
test('worker retries missing results and incomplete replay data without duplicate parse submissions',async()=>{
  const f=fixture();try {
    queued(f);let at=start,requests=0,parses=0;
    const fetchImpl=async(url)=>({ok:true,json:async()=>{
      if(url.includes('/request/')){parses++;return {job:{jobId:'parse1'}};}
      return ++requests===1?{match_id:1,leagueid:100}:payload();
    }});
    await runResultBatch(f.db,{automatic:false,now:()=>at,fetchImpl});
    assert.equal(f.db.prepare('SELECT ResultStatus FROM TrackedLeagueMatches').get().ResultStatus,'pending');
    at=new Date(+at+60000);await runResultBatch(f.db,{automatic:false,now:()=>at,fetchImpl});
    assert.equal(f.db.prepare('SELECT ResultStatus FROM TrackedLeagueMatches').get().ResultStatus,'imported');
    at=new Date(+at+3600000);await runResultBatch(f.db,{automatic:false,now:()=>at,fetchImpl});
    assert.equal(parses,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer').get().n,10);
  }finally{f.close();}
});
test('manual team corrections and mismatched identities are preserved',()=>{
  const f=fixture();try {
    const job=queued(f);assert.throws(()=>importLeagueMatch(f.db,{...payload(),leagueid:999},job),/identity/);
    assert.throws(()=>importLeagueMatch(f.db,{...payload(),match_id:999},job),/identity/);
    assert.throws(()=>importLeagueMatch(f.db,{...payload(),radiant_team_id:9999},job),/observed live game/);
    importLeagueMatch(f.db,payload(),job,start);
    updateMatchRecord(f.db,{matchId:1,teamRad:9999,teamDire:1002,winnerId:9999,originalTeamRad:1001,originalTeamDire:1002,leagueId:100});
    assert.equal(importLeagueMatch(f.db,payload(),job,start).imported,true);
    assert.deepEqual(f.db.prepare('SELECT TeamRad,TeamDire,WinnerId FROM MatchTeam').get(),{TeamRad:9999,TeamDire:1002,WinnerId:9999});
  }finally{f.close();}
});

test('worker reimports substitute-team data using saved team overrides, names, winner and manual series links',async()=>{
  const f=fixture();try{
    const reference=importLeagueMatch(f.db,payload(),queued(f),start);
    const source={...payload(2,{offset:3600}),radiant_team_id:9999,radiant_name:'Unused Dota team'};
    enqueueLeagueMatch(f.db,2,100,{teamRad:9999,teamDire:1002,stage:'g',now:start});
    const tracked=()=>f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=2').get();
    importLeagueMatch(f.db,source,tracked(),start);
    updateMatchRecord(f.db,{matchId:2,teamRad:1001,teamDire:1002,winnerId:1002,originalTeamRad:9999,originalTeamDire:1002,
      leagueId:100,seriesId:reference.seriesId});
    f.db.exec("UPDATE TeamInfo SET TeamName='Renamed official team' WHERE TeamId=1001");
    const membership=f.db.prepare('SELECT PlayerId,TeamId FROM MatchTeamPlayer WHERE MatchId=2 ORDER BY PlayerId').all();
    const parsed={...payload(2,{offset:3600,complete:true}),radiant_team_id:9999,radiant_name:'Unused Dota team'};
    parsed.players[0].ability_upgrades_arr=[5001,5002];
    parsed.players[0].purchase_log=[{time:-60,key:'tango'},{time:10,key:'branches'}];
    parsed.players[0].obs_placed=3;
    const urls=[],fetchImpl=async url=>{urls.push(url);return {ok:true,json:async()=>parsed};};
    enqueueLeagueMatch(f.db,2,100,{force:true,now:start});
    const results=await runResultBatch(f.db,{now:()=>start,fetchImpl});
    assert.equal(results.length,1);assert.equal(results[0].imported,true);assert.equal(results[0].enrichment,'ready');
    assert.deepEqual(urls,['https://api.opendota.com/api/matches/2']);
    assert.deepEqual(f.db.prepare('SELECT TeamRad,TeamDire,WinnerId FROM MatchTeam WHERE MatchId=2').get(),{TeamRad:1001,TeamDire:1002,WinnerId:1002});
    assert.equal(f.db.prepare('SELECT TeamName FROM TeamInfo WHERE TeamId=1001').get().TeamName,'Renamed official team');
    assert.deepEqual(f.db.prepare('SELECT PlayerId,TeamId FROM MatchTeamPlayer WHERE MatchId=2 ORDER BY PlayerId').all(),membership);
    assert.equal(f.db.prepare('SELECT SeriesId FROM SeriesMatch WHERE MatchId=2').get().SeriesId,reference.seriesId);
    assert.equal(tracked().TeamRad,1001);assert.equal(tracked().TeamDire,1002);assert.equal(tracked().SeriesId,reference.seriesId);
    assert.equal(tracked().EnrichmentStatus,'ready');assert.equal(tracked().LastError,null);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayerTimeline WHERE MatchId=2').get().n,20);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayerAbilityUpgrades WHERE MatchId=2').get().n,2);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayerPurchases WHERE MatchId=2').get().n,2);
    assert.equal(f.db.prepare('SELECT ObserversPlaced FROM MatchPlayer WHERE MatchId=2 AND PlayerId=1').get().ObserversPlaced,3);
    assert.equal(readGameplaySnapshot(f.db,2).radiant_team_id,9999,'Preserve upstream IDs in the source archive');
    assert.equal(refreshSeriesLifecycle(f.db,reference.seriesId).Status,'completed');
    enqueueLeagueMatch(f.db,2,100,{force:true,now:start});
    assert.equal((await runResultBatch(f.db,{now:()=>start,fetchImpl}))[0].enrichment,'ready');
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer WHERE MatchId=2').get().n,10);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayerAbilityUpgrades WHERE MatchId=2').get().n,2);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM SeriesMatch WHERE MatchId=2').get().n,1);
  }finally{f.close();}
});

test('reimport fills missing participants under saved sides even when upstream team IDs are unavailable',()=>{
  const f=fixture();try{
    const job=queued(f);
    f.db.exec(`INSERT INTO TeamInfo VALUES(9999,'Official override');
      INSERT INTO MatchTeam(MatchId,TeamRad,TeamDire,WinnerId,SeriesId,Duration) VALUES(1,9999,1002,1002,0,1800)`);
    f.db.prepare('INSERT INTO MatchLeague(MatchId,LeagueId,DatePlayed) VALUES(1,100,?)').run(start.toISOString());
    const source={...payload(),radiant_team_id:0,dire_team_id:0};
    assert.equal(importLeagueMatch(f.db,source,job,start).imported,true);
    assert.equal(f.db.prepare('SELECT WinnerId FROM MatchTeam WHERE MatchId=1').get().WinnerId,1002);
    assert.equal(f.db.prepare('SELECT TeamRad FROM TrackedLeagueMatches WHERE MatchId=1').get().TeamRad,9999);
    assert.deepEqual(f.db.prepare('SELECT TeamId,COUNT(*) n FROM MatchTeamPlayer WHERE MatchId=1 GROUP BY TeamId ORDER BY TeamId').all(),
      [{TeamId:1002,n:5},{TeamId:9999,n:5}]);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer WHERE MatchId=1 AND PlayerSlot<128 AND Winner=0').get().n,5);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer WHERE MatchId=1 AND PlayerSlot>=128 AND Winner=1').get().n,5);
  }finally{f.close();}
});

test('team overrides do not bypass saved player, hero or side identity checks',()=>{
  const f=fixture();try{
    const job=queued(f);importLeagueMatch(f.db,payload(),job,start);
    updateMatchRecord(f.db,{matchId:1,teamRad:9999,teamDire:1002,winnerId:9999,originalTeamRad:1001,originalTeamDire:1002,leagueId:100});
    const before=f.db.prepare('SELECT * FROM MatchTeam').all(),links=f.db.prepare('SELECT * FROM SeriesMatch').all();
    for(const alter of [data=>{data.players[0].account_id=999;},data=>{data.players[0].hero_id=50;},
      data=>{[data.players[0].player_slot,data.players[5].player_slot]=[data.players[5].player_slot,data.players[0].player_slot];}]){
      const source=payload();alter(source);
      assert.throws(()=>importLeagueMatch(f.db,source,job,start),/saved match participants/);
      assert.deepEqual(f.db.prepare('SELECT * FROM MatchTeam').all(),before);
      assert.deepEqual(f.db.prepare('SELECT * FROM SeriesMatch').all(),links);
    }
  }finally{f.close();}
});
test('shared request budget counts requests before sending and reserves headroom for results',()=>{
  const db=new Database(':memory:');try {
    let now=+start;
    for(let i=0;i<22;i++){assert.equal(reserveOpenDotaRequest(db,{now}).allowed,true);now+=2000;}
    assert.match(reserveOpenDotaRequest(db,{now}).reason,/reserved/);
    assert.equal(reserveOpenDotaRequest(db,{now,priority:'results'}).allowed,true);
    assert.equal(reserveOpenDotaRequest(db,{now:now+1,priority:'results'}).allowed,undefined);
    assert.equal(db.prepare('SELECT Requests FROM OpenDotaUsage WHERE Window=?').get('month:2026-11').Requests,23);
  }finally{db.close();}
});
test('live grouping retains completed snapshots with a current game and excludes remake numbering',()=>{
  const base={TrackedSeriesId:4,SeriesTeam1:1001,SeriesTeam2:1002,SeriesTeam1Wins:1,SeriesTeam2Wins:0};
  const groups=groupLiveSeries([{...base,MatchId:3,MatchStartedAt:'2026-11-09T02:00:00Z'}],
    [{...base,MatchId:1,MatchStartedAt:'2026-11-09T01:00:00Z',ImportStatus:{result:'remake'}},
     {...base,MatchId:2,MatchStartedAt:'2026-11-09T01:10:00Z',ImportStatus:{result:'imported'}}],new Date('2026-11-09T03:00:00Z'));
  assert.equal(groups.length,1);assert.equal(groups[0].live,true);
  assert.deepEqual(groups[0].games.map(g=>g.gameNumber),[null,1,2]);assert.deepEqual(groups[0].score,[1,0]);
});
test('BO3 brackets do not advance on game one, and grand finals require a separately configured format',()=>{
  const f=fixture();try {
    const bracket={upperBracket:[{matches:[{id:'ub',team1Id:1001,team2Id:1002,team1Name:'A',team2Name:'B',winnerTo:'final'}]}],lowerBracket:[],grandFinals:[{id:'final',team2Id:1002}]};
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify(bracket));
    for(let id=1;id<=2;id++) {
      const job=queued(f,id,{offset:(id-1)*3600});f.db.prepare("UPDATE TrackedLeagueMatches SET Stage='p' WHERE MatchId=?").run(id);job.Stage='p';
      importLeagueMatch(f.db,payload(id,{offset:(id-1)*3600}),job,new Date(+start+id*3600000));
      const saved=JSON.parse(f.db.prepare('SELECT PlayoffStructure FROM PlayoffBracket').get().PlayoffStructure);
      assert.equal(Boolean(saved.upperBracket[0].matches[0].seriesId),id===2);
      assert.equal(saved.grandFinals[0].seriesId,undefined,'An upper-bracket result cannot be reused for a grand final between the same teams');
    }
    const finals={...bracket,upperBracket:[{matches:[{...bracket.upperBracket[0].matches[0],seriesId:1}]}],grandFinals:[{id:'final',team1Id:1001,team2Id:1002}]};
    f.db.prepare('UPDATE PlayoffBracket SET PlayoffStructure=?').run(JSON.stringify(finals));
    assert.equal(seriesFormat(f.db,100,'p',[1001,1002]).bestOf,null);
    f.db.exec('UPDATE MatchResultsSettings SET GrandFinalBestOf=5');
    assert.equal(seriesFormat(f.db,100,'p',[1001,1002]).bestOf,5);
    assert.equal(seriesFormat(f.db,100,'p',[1001,1002],{BestOf:3}).bestOf,3,'Explicit fixture wins over defaults');
    advanceCompletedPlayoffSeries(f.db,100);
  }finally{f.close();}
});
test('a plain scheduling post pairs a live playoff game with its BO3 fixture and bracket match',()=>{
  const f=fixture();try {
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,1,2)');
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify({
      upperBracket:[{matches:[{id:'ub',team1Id:1001,team2Id:1002}]}],lowerBracket:[],grandFinals:[]}));
    const message={messageId:'123',channelId:'1',authoredAt:'2026-11-07T15:00:00Z',content:'1001 vs 1002 2026-11-08 8pm'};
    const posted=new Date('2026-11-07T15:01:00Z');
    assert.equal(f.schedules.ingest({...message,content:message.content+' BO5'},1,posted).issue,'invalid_series_format');
    const post=f.schedules.ingest(message,1,posted);
    assert.equal(post.status,'parsed');
    assert.equal(f.schedules.get(post.eventId).ScheduledStartUtc,start.toISOString());
    observeLeagueMatches(f.db,100,[{MatchId:3,RadiantTeamId:1002,DireTeamId:1001,GameDuration:0}],start);
    const fixture=f.schedules.get(post.eventId);
    assert.ok(fixture.SeriesId);
    assert.deepEqual(f.db.prepare('SELECT Stage,BestOf,FormatSource,BracketMatchId,EventId FROM SeriesInfo JOIN SeriesLifecycle USING(SeriesId) WHERE SeriesId=?').get(fixture.SeriesId),
      {Stage:'p',BestOf:3,FormatSource:'fixture',BracketMatchId:'ub',EventId:post.eventId});
  }finally{f.close();}
});
test('an explicit BO7 final overrides the seeded format and needs four wins before the bracket records it',()=>{
  const f=fixture();try {
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,1,2)');
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify({
      upperBracket:[],lowerBracket:[],grandFinals:[{id:'gf',bracket:'grand',team1Id:1001,team2Id:1002,bestOf:3}]}));
    const post=f.schedules.ingest({messageId:'123',channelId:'1',authoredAt:'2026-11-07T15:00:00Z',
      content:'1001 vs 1002 2026-11-08 8pm grand final BO7'},1,new Date('2026-11-07T15:01:00Z'));
    assert.equal(post.status,'parsed');
    for(let i=0;i<4;i++) {
      const now=new Date(+start+i*3600000),id=3+i;
      observeLeagueMatches(f.db,100,[{MatchId:id,RadiantTeamId:1001,DireTeamId:1002,GameDuration:0}],now);
      const tracked=f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=?').get(id);
      assert.equal(tracked.EventId,post.eventId);
      importLeagueMatch(f.db,payload(id,{offset:i*3600}),tracked,now);
      const final=JSON.parse(f.db.prepare('SELECT PlayoffStructure FROM PlayoffBracket').get().PlayoffStructure).grandFinals[0];
      if(i<3)assert.equal(final.seriesId,undefined);
      else assert.deepEqual([final.seriesId,final.bestOf,final.team1Score],[tracked.SeriesId,7,4]);
    }
  }finally{f.close();}
});
test('a regular-season fixture cannot classify a live playoff result as a group series',()=>{
  const f=fixture();try {
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,1,2)');
    const fixture=f.schedules.save(1,{team1Key:11,team2Key:12,stage:'regular',bestOf:2,scheduledStartUtc:start.toISOString()});
    const bracket={upperBracket:[{matches:[{id:'ub',team1Id:1001,team2Id:1002,winnerTo:'final'}]}],
      lowerBracket:[],grandFinals:[{id:'final',team2Id:1002}]};
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify(bracket));
    let seriesId;
    for(const [index,id] of [3,4].entries()) {
      const offset=index*3600,now=new Date(+start+offset*1000);
      observeLeagueMatches(f.db,100,[{MatchId:id,RadiantTeamId:1001,DireTeamId:1002,GameDuration:0}],now);
      const tracked=f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=?').get(id);
      const imported=importLeagueMatch(f.db,payload(id,{offset}),tracked,now);
      seriesId??=imported.seriesId;
      assert.equal(imported.seriesId,seriesId);
      assert.equal(tracked.Stage,'p');
      assert.equal(tracked.EventId,null);
      const state=refreshSeriesLifecycle(f.db,seriesId,now);
      assert.equal(state.BestOf,3);
      assert.equal(state.Team1Wins,index+1);
      assert.equal(state.Status,index===0?'in_progress':'completed');
    }
    assert.equal(f.schedules.get(fixture.EventId).SeriesId,null);
    const saved=JSON.parse(f.db.prepare('SELECT PlayoffStructure FROM PlayoffBracket').get().PlayoffStructure);
    assert.equal(saved.upperBracket[0].matches[0].seriesId,seriesId);
    assert.equal(saved.grandFinals[0].team1Id,1001);
  }finally{f.close();}
});
test('repairing a previously misclassified playoff series advances the bracket using its imported games',()=>{
  const f=fixture();try {
    const event=f.schedules.save(1,{team1Key:11,team2Key:12,stage:'regular',bestOf:2,scheduledStartUtc:start.toISOString()});
    const bracket={upperBracket:[{matches:[{id:'ub',team1Id:1001,team2Id:1002,winnerTo:'final'}]}],
      lowerBracket:[],grandFinals:[{id:'final',team2Id:1002}]};
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify(bracket));
    // Reproduce the historical classification with the boundary applied after the import.
    const first=importLeagueMatch(f.db,payload(3),queued(f,3),start);
    importLeagueMatch(f.db,payload(4,{offset:3600}),queued(f,4,{offset:3600}),new Date(+start+3600000));
    assert.equal(f.schedules.get(event.EventId).SeriesId,first.seriesId);
    const storedBracket=()=>JSON.parse(f.db.prepare('SELECT PlayoffStructure FROM PlayoffBracket').get().PlayoffStructure);
    assert.throws(()=>repairPlayoffSeriesStage(f.db,first.seriesId),/after the playoff stage boundary/);
    assert.equal(storedBracket().grandFinals[0].team1Id,undefined);
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,1,2)');
    const revision=f.db.prepare('SELECT Revision FROM MatchResultsState WHERE Id=1').get().Revision;
    const repaired=repairPlayoffSeriesStage(f.db,first.seriesId);
    assert.equal(repaired.BestOf,3);
    assert.equal(repaired.EventId,null);
    assert.equal(repaired.Status,'completed');
    assert.deepEqual(f.db.prepare('SELECT DISTINCT Stage FROM TrackedLeagueMatches').all(),[{Stage:'p'}]);
    assert.equal(storedBracket().upperBracket[0].matches[0].seriesId,first.seriesId);
    assert.equal(storedBracket().grandFinals[0].team1Id,1001);
    assert.equal(f.db.prepare('SELECT Revision FROM MatchResultsState WHERE Id=1').get().Revision,revision+1);
    assert.equal(f.schedules.get(event.EventId).BestOf,2);
    repairPlayoffSeriesStage(f.db,first.seriesId);
    assert.equal(f.db.prepare('SELECT Revision FROM MatchResultsState WHERE Id=1').get().Revision,revision+1);
  }finally{f.close();}
});

for(const stage of ['g','p'])test(`startup corrects a live ${stage} BO2 fixture before the next game and advances only after a BO3 clinch`,()=>{
  const f=fixture();try {
    const event=f.schedules.save(1,{team1Key:12,team2Key:11,stage:'regular',bestOf:2,scheduledStartUtc:start.toISOString()});
    const bracket={upperBracket:[{matches:[{id:'ub',team1Id:1002,team2Id:1001,winnerTo:'final'}]}],lowerBracket:[],grandFinals:[{id:'final'}]};
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify(bracket));
    observeLeagueMatches(f.db,100,[{MatchId:3,RadiantTeamId:1001,DireTeamId:1002,GameDuration:0}],start);
    const id=f.schedules.get(event.EventId).SeriesId;
    f.db.prepare('UPDATE SeriesInfo SET Stage=? WHERE SeriesId=?').run(stage,id);
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,1,2)');
    const check=()=>reconcilePlayoffMatchups(f.db,f.schedules,start);
    assert.deepEqual(check(),{repaired:[{seriesId:id,eventId:event.EventId,matchId:'ub'}],skipped:[]});
    const current=f.schedules.get(event.EventId);
    assert.deepEqual([current.Stage,current.BestOf,current.SeriesId,current.Revision,current.Status],['playoff',3,id,2,'started']);
    assert.deepEqual(f.db.prepare('SELECT Stage,EventId FROM TrackedLeagueMatches').get(),{Stage:'p',EventId:event.EventId});
    assert.deepEqual(f.db.prepare('SELECT BestOf,BracketMatchId,Status FROM SeriesLifecycle').get(),{BestOf:3,BracketMatchId:'ub',Status:'in_progress'});
    assert.deepEqual(check(),{repaired:[],skipped:[]});
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM ScheduleEventRevisions').get().n,2);
    for(let i=0;i<3;i++) {
      const now=new Date(+start+i*3600000),swap=i===1;
      if(i)observeLeagueMatches(f.db,100,[{MatchId:3+i,RadiantTeamId:swap?1002:1001,DireTeamId:swap?1001:1002,GameDuration:0}],now);
      const job=f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=?').get(3+i);
      assert.equal(job.SeriesId,id);
      importLeagueMatch(f.db,payload(3+i,{offset:i*3600,swap}),job,now);
      const saved=JSON.parse(f.db.prepare('SELECT PlayoffStructure FROM PlayoffBracket').get().PlayoffStructure);
      assert.equal(saved.grandFinals[0].team1Id,i===2?1001:undefined);
    }
  }finally{f.close();}
});
test('startup reopens a 1–1 BO2 and reconnects the same-day fixture even if pairing originally ignored it',()=>{
  const f=fixture();try {
    const {seriesId}=importLeagueMatch(f.db,payload(3),queued(f,3),start);
    importLeagueMatch(f.db,payload(4,{swap:true,offset:3600}),queued(f,4,{swap:true,offset:3600}),new Date(+start+3600000));
    const event=f.schedules.save(1,{team1Key:11,team2Key:12,stage:'regular',bestOf:2,scheduledStartUtc:start.toISOString()});
    assert.equal(event.SeriesId,null);
    assert.equal(f.db.prepare('SELECT Status FROM SeriesLifecycle').get().Status,'completed');
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,1,2)');
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify({
      upperBracket:[],lowerBracket:[{matches:[{id:'lb',team1Id:1001,team2Id:1002}]}],grandFinals:[]}));
    const report=reconcilePlayoffMatchups(f.db,f.schedules,new Date(+start+7200000));
    assert.deepEqual(report,{repaired:[{seriesId,eventId:event.EventId,matchId:'lb'}],skipped:[]});
    assert.deepEqual(f.db.prepare('SELECT Team1Wins,Team2Wins,Status FROM SeriesLifecycle').get(),
      {Team1Wins:1,Team2Wins:1,Status:'in_progress'});
    assert.equal(f.schedules.get(event.EventId).Status,'started');
  }finally{f.close();}
});
test('startup repairs only verified playoff fixtures and rolls back a conflicting score',()=>{
  const f=fixture();try {
    const event=f.schedules.save(1,{team1Key:11,team2Key:12,stage:'regular',bestOf:2,scheduledStartUtc:start.toISOString()});
    const {seriesId}=importLeagueMatch(f.db,payload(3),queued(f,3),start);
    const bracket={upperBracket:[{matches:[{id:'ub',team1Id:1001,team2Id:1002,team2Score:1}]}],lowerBracket:[],grandFinals:[]};
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify(bracket));
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,3,4)');
    const check=()=>reconcilePlayoffMatchups(f.db,f.schedules,start);
    assert.deepEqual(check(),{repaired:[],skipped:[]});
    f.db.exec('UPDATE LeagueStageBoundaries SET GroupEndMatchId=1,TieBreakerEndMatchId=2');
    assert.match(check().skipped[0].reason,/disagree/);
    assert.equal(f.schedules.get(event.EventId).Revision,1);
    assert.equal(f.db.prepare('SELECT BestOf FROM SeriesLifecycle').get().BestOf,2);
    bracket.upperBracket[0].matches[0].team2Score=0;
    f.db.prepare('UPDATE PlayoffBracket SET PlayoffStructure=?').run(JSON.stringify(bracket));
    repairPlayoffSeriesStage(f.db,seriesId,start);
    assert.equal(check().repaired[0].eventId,event.EventId);
    assert.equal(f.schedules.get(event.EventId).BestOf,3);
    assert.equal(f.db.prepare('SELECT Team1Wins FROM SeriesLifecycle').get().Team1Wins,1);
  }finally{f.close();}
});
test('a saved BO2 classification is repaired before the next playoff game is paired',()=>{
  const f=fixture();try {
    const event=f.schedules.save(1,{team1Key:11,team2Key:12,stage:'regular',bestOf:2,scheduledStartUtc:start.toISOString()});
    const bracket={upperBracket:[{matches:[{id:'ub',team1Id:1001,team2Id:1002}]}],lowerBracket:[],grandFinals:[]};
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify(bracket));
    const first=importLeagueMatch(f.db,payload(3),queued(f,3),start);
    assert.equal(refreshSeriesLifecycle(f.db,first.seriesId,start).BestOf,2);
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,1,2)');
    const now=new Date(+start+3600000);
    observeLeagueMatches(f.db,100,[{MatchId:4,RadiantTeamId:1002,DireTeamId:1001,GameDuration:0}],now);
    const tracked=f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=4').get();
    assert.equal(tracked.SeriesId,first.seriesId);
    importLeagueMatch(f.db,payload(4,{offset:3600,swap:true}),tracked,now);
    const state=refreshSeriesLifecycle(f.db,first.seriesId,now);
    assert.equal(state.BestOf,3);assert.equal(state.Status,'in_progress');
    assert.equal(state.EventId,null);assert.equal(f.schedules.get(event.EventId).BestOf,2);
    assert.deepEqual([state.Team1Wins,state.Team2Wins],[1,1]);
    assert.equal(f.db.prepare('SELECT Stage FROM SeriesInfo WHERE SeriesId=?').get(first.seriesId).Stage,'p');
    assert.deepEqual(f.db.prepare('SELECT DISTINCT Stage FROM TrackedLeagueMatches').all(),[{Stage:'p'}]);
    const thirdNow=new Date(+start+7200000);
    observeLeagueMatches(f.db,100,[{MatchId:5,RadiantTeamId:1001,DireTeamId:1002,GameDuration:0}],thirdNow);
    const third=f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=5').get();
    assert.equal(third.SeriesId,first.seriesId);
    importLeagueMatch(f.db,payload(5,{offset:7200}),third,thirdNow);
    assert.equal(refreshSeriesLifecycle(f.db,first.seriesId,thirdNow).Status,'completed');
    const saved=JSON.parse(f.db.prepare('SELECT PlayoffStructure FROM PlayoffBracket').get().PlayoffStructure);
    assert.equal(saved.upperBracket[0].matches[0].seriesId,first.seriesId);
  }finally{f.close();}
});

test('stage reconciliation preserves historical games and rolls back an ambiguous playoff repair',()=>{
  const f=fixture();try {
    const first=importLeagueMatch(f.db,payload(3),queued(f,3),start);
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,3,4)');
    assert.equal(refreshSeriesLifecycle(f.db,first.seriesId,start).BestOf,2,'A group game remains BO2 during playoffs');
    f.db.exec('UPDATE LeagueStageBoundaries SET GroupEndMatchId=1,TieBreakerEndMatchId=2');
    assert.throws(()=>refreshSeriesLifecycle(f.db,first.seriesId,start),/unique playoff matchup/);
    assert.equal(f.db.prepare('SELECT Stage FROM SeriesInfo WHERE SeriesId=?').get(first.seriesId).Stage,'g');
    assert.equal(f.db.prepare('SELECT BestOf FROM SeriesLifecycle WHERE SeriesId=?').get(first.seriesId).BestOf,2);
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify({
      upperBracket:[{matches:[{id:'ub',team1Id:1001,team2Id:1002}]}],lowerBracket:[],grandFinals:[]}));
    const repaired=refreshSeriesLifecycle(f.db,first.seriesId,start);
    assert.equal(repaired.BestOf,3);assert.equal(repaired.Status,'in_progress');
    const revision=f.db.prepare('SELECT Revision FROM MatchResultsState').get().Revision;
    refreshSeriesLifecycle(f.db,first.seriesId,start);
    assert.equal(f.db.prepare('SELECT Revision FROM MatchResultsState').get().Revision,revision,'Repeated refreshes do not repeat the repair');
  }finally{f.close();}
});

test('a live series saved as BO2 is repaired on its next observation before any result arrives',()=>{
  const f=fixture();try {
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify({
      upperBracket:[{matches:[{id:'ub',team1Id:1001,team2Id:1002}]}],lowerBracket:[],grandFinals:[]}));
    const live={MatchId:3,RadiantTeamId:1001,DireTeamId:1002,GameDuration:0};
    observeLeagueMatches(f.db,100,[live],start);
    const {SeriesId}=f.db.prepare('SELECT SeriesId FROM TrackedLeagueMatches').get();
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,1,2)');
    observeLeagueMatches(f.db,100,[live],new Date(+start+1000));
    const state=refreshSeriesLifecycle(f.db,SeriesId,start);
    assert.equal(state.BestOf,3);assert.equal(state.Status,'in_progress');
    assert.equal(state.games.length,0);
    assert.equal(f.db.prepare('SELECT Stage FROM TrackedLeagueMatches').get().Stage,'p');
  }finally{f.close();}
});
test('nightly closes a one-game series, preserves scores and standings, and ordinary refreshes keep it closed',()=>{
  const f=fixture();try {
    const {seriesId}=importLeagueMatch(f.db,payload(),queued(f),start);
    const at=new Date('2026-11-09T10:00:00Z');
    const standings=f.db.prepare('SELECT * FROM LeagueStandings ORDER BY TeamId').all();
    assert.equal(refreshSeriesLifecycle(f.db,seriesId,at).Status,'in_progress');
    assert.deepEqual(closeNightlySeries(f.db,100,at),[seriesId]);
    const state=refreshSeriesLifecycle(f.db,seriesId,new Date(+at+3600000));
    assert.equal(state.Status,'closed');assert.equal(state.Team1Wins,1);assert.equal(state.Team2Wins,0);
    assert.deepEqual(f.db.prepare('SELECT * FROM LeagueStandings ORDER BY TeamId').all(),standings);
    const revision=f.db.prepare('SELECT Revision FROM MatchResultsState').get().Revision;
    assert.deepEqual(closeNightlySeries(f.db,100,at),[]);
    assert.equal(f.db.prepare('SELECT Revision FROM MatchResultsState').get().Revision,revision,'Repeated closure is a no-op');
    assert.equal(verifiedFixtureGames(f.db,{}, {SeriesId:seriesId,BestOf:2}),null,'A partial series is not a complete betting result');
    const late=payload(2,{offset:3600});
    importLeagueMatch(f.db,late,queued(f,2,{offset:3600}),new Date(+at+7200000));
    const complete=refreshSeriesLifecycle(f.db,seriesId,at);
    assert.equal(complete.Status,'completed');assert.equal(complete.Team1Wins,2);
  }finally{f.close();}
});

test('nightly also closes games played after midnight, while live games and future series stay open',()=>{
  const f=fixture();try {
    const offset=5*3600;
    const {seriesId}=importLeagueMatch(f.db,payload(1,{offset}),queued(f,1,{offset}),start);
    const at=new Date('2026-11-09T10:00:00Z');
    observeLeagueMatches(f.db,100,[{MatchId:2,RadiantTeamId:1001,DireTeamId:1002,GameDuration:100}],new Date('2026-11-09T07:00:00Z'));
    f.db.exec("INSERT INTO LiveMatchCurrentState(MatchId,LeagueId,SnapshotHash) VALUES(2,100,'live')");
    assert.deepEqual(closeNightlySeries(f.db,100,at),[],'The next live game protects the entire series');
    assert.equal(refreshSeriesLifecycle(f.db,seriesId,at).Status,'in_progress');
    f.db.exec("DELETE FROM LiveMatchCurrentState;UPDATE TrackedLeagueMatches SET ResultStatus='remake' WHERE MatchId=2");
    assert.deepEqual(closeNightlySeries(f.db,200,at),[],'Closure is limited to the selected league');
    f.db.prepare("UPDATE SeriesInfo SET DateCreated='2026-11-10' WHERE SeriesId=?").run(seriesId);
    assert.deepEqual(closeNightlySeries(f.db,100,at),[],'Future series are left open');
    f.db.prepare("UPDATE SeriesInfo SET DateCreated='2026-11-09' WHERE SeriesId=?").run(seriesId);
    assert.deepEqual(closeNightlySeries(f.db,100,at),[seriesId]);
  }finally{f.close();}
});

test('a closed unscheduled series is not reused for another game on the same date',()=>{
  const f=fixture();try {
    const {seriesId}=importLeagueMatch(f.db,payload(),queued(f),start);
    closeNightlySeries(f.db,100,new Date('2026-11-09T03:00:00Z'));
    observeLeagueMatches(f.db,100,[{MatchId:2,RadiantTeamId:1001,DireTeamId:1002,GameDuration:100}],new Date('2026-11-09T03:30:00Z'));
    const next=f.db.prepare('SELECT SeriesId FROM TrackedLeagueMatches WHERE MatchId=2').get().SeriesId;
    assert.notEqual(next,seriesId);assert.ok(next);
    assert.equal(refreshSeriesLifecycle(f.db,seriesId,start).Status,'closed');
  }finally{f.close();}
});

test('nightly closure preserves completed series and does not advance an incomplete playoff series',()=>{
  const f=fixture();try {
    const bracket={upperBracket:[{matches:[{id:'ub',team1Id:1001,team2Id:1002,winnerTo:'final'}]}],lowerBracket:[],grandFinals:[{id:'final'}]};
    f.db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify(bracket));
    const job=queued(f);job.Stage='p';f.db.exec("UPDATE TrackedLeagueMatches SET Stage='p'");
    const {seriesId}=importLeagueMatch(f.db,payload(),job,start);
    const at=new Date('2026-11-09T10:00:00Z');
    assert.deepEqual(closeNightlySeries(f.db,100,at),[seriesId]);
    advanceCompletedPlayoffSeries(f.db,100,at);
    assert.deepEqual(JSON.parse(f.db.prepare('SELECT PlayoffStructure FROM PlayoffBracket').get().PlayoffStructure),bracket);
    assert.equal(refreshSeriesLifecycle(f.db,seriesId,at).Status,'closed');
    f.db.prepare('UPDATE SeriesLifecycle SET BestOf=1 WHERE SeriesId=?').run(seriesId);
    assert.equal(refreshSeriesLifecycle(f.db,seriesId,at).Status,'completed');
    assert.deepEqual(closeNightlySeries(f.db,100,at),[]);
  }finally{f.close();}
});

test('nightly closure ignores empty and disputed series and rolls back when an update fails',()=>{
  const f=fixture();try {
    const {seriesId}=importLeagueMatch(f.db,payload(),queued(f),start);
    const at=new Date('2026-11-09T10:00:00Z');
    const revision=f.db.prepare('SELECT Revision FROM MatchResultsState').get().Revision;
    f.db.exec("CREATE TRIGGER prevent_series_close BEFORE UPDATE ON SeriesLifecycle WHEN NEW.Status='closed' BEGIN SELECT RAISE(ABORT,'closure blocked'); END");
    assert.throws(()=>closeNightlySeries(f.db,100,at),/closure blocked/);
    assert.equal(refreshSeriesLifecycle(f.db,seriesId,at).Status,'in_progress');
    assert.equal(f.db.prepare('SELECT Revision FROM MatchResultsState').get().Revision,revision);
    f.db.exec("DROP TRIGGER prevent_series_close;UPDATE SeriesLifecycle SET Status='needs_review'");
    assert.deepEqual(closeNightlySeries(f.db,100,at),[]);
    f.db.exec("DELETE FROM SeriesMatch;UPDATE SeriesLifecycle SET Status='in_progress'");
    assert.deepEqual(closeNightlySeries(f.db,100,at),[]);
  }finally{f.close();}
});

test('a replacement fixture format takes precedence without using the replaced fixture rules',()=>{
  const f=fixture();try {
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,1,NULL)');
    const input={team1Key:11,team2Key:12,stage:'tiebreaker',bestOf:1,scheduledStartUtc:start.toISOString()};
    const event=f.schedules.save(1,input);
    enqueueLeagueMatch(f.db,2,100,{now:start});
    const tracked=f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=2').get();
    importLeagueMatch(f.db,payload(2),tracked,start);
    const seriesId=f.schedules.get(event.EventId).SeriesId;
    assert.equal(refreshSeriesLifecycle(f.db,seriesId).Status,'completed');
    const current=f.schedules.get(event.EventId);
    const replacement=f.schedules.save(1,{...input,eventId:current.EventId,revision:current.Revision,bestOf:3});
    assert.equal(f.schedules.get(event.EventId).Status,'replaced');
    assert.equal(replacement.SeriesId,seriesId);
    const state=refreshSeriesLifecycle(f.db,seriesId);
    assert.equal(state.EventId,replacement.EventId);assert.equal(state.BestOf,3);assert.equal(state.Status,'in_progress');
  }finally{f.close();}
});

test('stage boundaries and tiebreaker pool formats are read without assuming grand-final stages',()=>{
  const f=fixture();try {
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,10,20)');
    assert.deepEqual([5,15,25].map(id=>stageForLeagueMatch(f.db,100,id)),['g','t','p']);
    f.db.exec('DELETE FROM LeagueStageBoundaries');
    assert.equal(stageForLeagueMatch(f.db,100,25),'g');
    f.db.prepare('INSERT INTO LeagueQualificationStages(LeagueId,SnapshotJson,StartedAtUtc) VALUES(100,?,?)')
      .run(JSON.stringify({pools:[{id:'upper',bestOf:1,teams:[{TeamId:1001},{TeamId:1002}]}]}),start.toISOString());
    assert.equal(seriesFormat(f.db,100,'t',[1001,1002]).bestOf,1);
    assert.equal(seriesFormat(f.db,100,'t',[1001,9999]).bestOf,null);
  }finally{f.close();}
});
test('a failed core transaction leaves no partial match, and manual retry works with automation disabled',async()=>{
  const f=fixture();try {
    const job=queued(f);const broken=payload();broken.players[0].gold_per_min=null;
    assert.throws(()=>importLeagueMatch(f.db,broken,job),/scoreboard/);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchTeam').get().n,0);
    assert.equal(claimResultJob(f.db,'disabled',start),null);
    enqueueLeagueMatch(f.db,1,100,{force:true,now:start});
    assert.equal(claimResultJob(f.db,'manual',start).MatchId,1);
    assert.equal(claimResultJob(f.db,'other',start),null);
    assert.equal(f.db.prepare('SELECT ManualRequested FROM TrackedLeagueMatches').get().ManualRequested,0);
  }finally{f.close();}
});
test('rate-limit cooldowns are persisted and later calls do not bypass the shared throttle',async()=>{
  const db=new Database(':memory:');try {
    const headers=new Headers({'retry-after':'300'});
    const response=await fetchOpenDota('https://api.opendota.com/api/matches/1',{db,fetchImpl:async()=>({status:429,headers}),priority:'results'});
    assert.equal(response.status,429);
    const permit=reserveOpenDotaRequest(db,{priority:'results'});
    assert.match(permit.reason,/rate limit/);assert.ok(permit.retryAt>Date.now()+290000);
    let requests=0;
    await assert.rejects(()=>fetchOpenDota('https://api.opendota.com/api/matches/2',{db,fetchImpl:async()=>{requests++;}}),{code:'OPENDOTA_DEFERRED'});
    assert.equal(requests,0);
  }finally{db.close();}
});
test('unscheduled games spanning midnight retain their in-progress series and snapshots are never deleted by import',()=>{
  const f=fixture();try {
    const first=queued(f);first.StartedAt='2026-11-09T04:30:00Z';
    const data={...payload(),start_time:Date.parse(first.StartedAt)/1000};importLeagueMatch(f.db,data,first,start);
    const id=f.db.prepare('SELECT SeriesId FROM TrackedLeagueMatches WHERE MatchId=1').get().SeriesId;
    const second=queued(f,2);second.StartedAt='2026-11-09T05:30:00Z';
    f.db.prepare('INSERT INTO LiveMatchSnapshots(MatchId,LeagueId,SnapshotHash) VALUES(2,100,?)').run('saved-live-snapshot');
    importLeagueMatch(f.db,{...payload(2),start_time:Date.parse(second.StartedAt)/1000},second,start);
    assert.equal(f.db.prepare('SELECT SeriesId FROM TrackedLeagueMatches WHERE MatchId=2').get().SeriesId,id);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM LiveMatchSnapshots').get().n,1);
  }finally{f.close();}
});
for(const prior of ['2,3,5','1,2,3,5'])test(`fixture migration from ${prior} preserves IDs, revision history, triggers and the autoincrement sequence`,()=>{
  const f=fixture();try {
    const event=f.schedules.save(1,{team1Key:11,team2Key:12,stage:'regular',bestOf:2,scheduledStartUtc:start.toISOString()});
    const before=f.db.prepare('SELECT * FROM ScheduledEvents').all(),revisions=f.db.prepare('SELECT * FROM ScheduleEventRevisions').all();
    const sql=f.db.prepare("SELECT sql FROM sqlite_master WHERE name='ScheduledEvents'").get().sql;
    f.db.exec(sql.replace('ScheduledEvents','ScheduledEvents_old').replace('IN (1,2,3,5,7,9)',`IN (${prior})`));
    f.db.exec('INSERT INTO ScheduledEvents_old SELECT * FROM ScheduledEvents;DROP TABLE ScheduledEvents;ALTER TABLE ScheduledEvents_old RENAME TO ScheduledEvents;');
    f.db.exec("UPDATE sqlite_sequence SET seq=99 WHERE name='ScheduledEvents';CREATE TABLE FixtureTouch(EventId INTEGER);CREATE TRIGGER KeepFixtureTrigger AFTER UPDATE ON ScheduledEvents BEGIN INSERT INTO FixtureTouch VALUES(NEW.EventId);END;");
    const migrated=new ScheduleStore(f.db);
    assert.deepEqual(f.db.prepare('SELECT * FROM ScheduledEvents').all(),before);
    assert.deepEqual(f.db.prepare('SELECT * FROM ScheduleEventRevisions').all(),revisions);
    const one=migrated.save(1,{team1Key:11,team2Key:12,stage:'tiebreaker',bestOf:1,scheduledStartUtc:start.toISOString()});
    assert.equal(one.EventId,100);assert.equal(one.BestOf,1);
    f.db.prepare('UPDATE ScheduledEvents SET Revision=Revision+1 WHERE EventId=?').run(event.EventId);
    assert.equal(f.db.prepare('SELECT EventId FROM FixtureTouch').get().EventId,event.EventId);
    migrated.save(1,{team1Key:11,team2Key:12,stage:'playoff',bestOf:7,scheduledStartUtc:start.toISOString()});
    new ScheduleStore(f.db);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM ScheduledEvents').get().n,3);
  }finally{f.close();}
});
test('admin import settings require authorization, reject stale edits, and queue manual work without opening automation',async()=>{
  const f=fixture();let server;
  try {
    const app=express();app.use(express.json());
    app.use((req,res,next)=>{const user=req.get('x-test-user');req.isAuthenticated=()=>Boolean(user);req.user=user?{id:String(76561197960265728n+BigInt(user))}:null;
      return user==='99'?next():res.sendStatus(user?403:401);});
    app.use('/api/admin/matches',createAdminMatchRouter({league:f.db,schedules:f.schedules}));
    server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
    const request=(path,method='GET',body,user='99')=>fetch(`http://127.0.0.1:${server.address().port}/api/admin/matches/imports${path}`,{
      method,headers:{'Content-Type':'application/json',...(user?{'x-test-user':user}:{})},...(body?{body:JSON.stringify(body)}:{})});
    assert.equal((await request('','GET',null,null)).status,401);assert.equal((await request('','GET',null,'1')).status,403);
    const initial=await(await request('')).json();assert.equal(initial.settings.Enabled,0);assert.equal(initial.settings.GrandFinalBestOf,null);
    const settings={enabled:false,playoffBestOf:3,grandFinalBestOf:5,revision:initial.settings.Revision};
    assert.equal((await request('/settings','PUT',settings)).status,200);
    assert.equal((await request('/settings','PUT',settings)).status,409);
    assert.equal((await request('','POST',{seasonId:1,matchId:100})).status,200);
    assert.equal(f.db.prepare('SELECT ManualRequested FROM TrackedLeagueMatches WHERE MatchId=100').get().ManualRequested,1);
    assert.equal(f.db.prepare('SELECT Enabled FROM MatchResultsSettings').get().Enabled,0);
    assert.equal((await request('','POST',{seasonId:999,matchId:100})).status,400);
  }finally{server?.closeAllConnections();if(server)await new Promise(resolve=>server.close(resolve));f.close();}
});
test('deleted imported matches stay deleted until an admin explicitly requests reimport',async()=>{
  const f=fixture();try {
    const job=queued(f);importLeagueMatch(f.db,payload(),job,start);
    deleteMatchRecords(f.db,1);
    const tracked=f.db.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=1').get();
    assert.throws(()=>importLeagueMatch(f.db,payload(),tracked,start),/explicit admin reimport/);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchTeam').get().n,0);
    enqueueLeagueMatch(f.db,1,100,{force:true,now:start});
    const results=await runResultBatch(f.db,{now:()=>start,fetchImpl:async()=>({ok:true,json:async()=>payload(1,{complete:true})})});
    assert.equal(results.length,1);assert.equal(results[0].imported,true);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchTeam').get().n,1);
    assert.equal(f.db.prepare('SELECT WinnerId FROM MatchTeam').get().WinnerId,1001);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer').get().n,10);
  }finally{f.close();}
});

test('deleting a played game immediately reduces its team record and reopens the incomplete series',()=>{
  const f=fixture();try {
    importLeagueMatch(f.db,payload(),queued(f),start);
    importLeagueMatch(f.db,payload(2,{offset:3600}),queued(f,2,{offset:3600}),start);
    const readSeries=()=>f.db.prepare('SELECT Status,Team1Wins,Team2Wins FROM SeriesLifecycle LIMIT 1').get();
    assert.deepEqual(readSeries(),{Status:'completed',Team1Wins:2,Team2Wins:0});
    assert.equal(f.db.prepare('SELECT Wins FROM LeagueStandings WHERE TeamId=1001').get().Wins,2);
    deleteMatchRecords(f.db,1);
    assert.deepEqual(readSeries(),{Status:'in_progress',Team1Wins:1,Team2Wins:0});
    assert.equal(f.db.prepare('SELECT Wins FROM LeagueStandings WHERE TeamId=1001').get().Wins,1);
    assert.equal(f.db.prepare('SELECT Losses FROM LeagueStandings WHERE TeamId=1002').get().Losses,1);
    assert.equal(f.db.prepare('SELECT MatchId FROM SeriesMatch').get().MatchId,2);
  }finally{f.close();}
});

test('remakes do not count as games, and a delayed Captains Mode draft is retrieved without duplicate parse requests',async()=>{
  const f=fixture();try {
    queued(f);let at=start,attempt=0,parses=0;
    const fetchImpl=async url=>({ok:true,json:async()=>{
      if(url.includes('/request/')){parses++;return {job:{jobId:'remake_parse'}};}
      const data={...payload(),duration:0,game_mode:2,radiant_score:0,dire_score:0};
      return ++attempt===1?data:{...data,version:22,picks_bans:Array.from({length:10},(_,i)=>({is_pick:true,hero_id:i+1,team:i<5?0:1,order:i}))};
    }});
    await runResultBatch(f.db,{automatic:false,now:()=>at,fetchImpl});
    assert.equal(f.db.prepare('SELECT ResultStatus FROM TrackedLeagueMatches').get().ResultStatus,'remake');
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchTeam').get().n,0);
    at=new Date(+at+3600000);await runResultBatch(f.db,{automatic:false,now:()=>at,fetchImpl});
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM RemakeDraftSources').get().n,1);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM SeriesMatch').get().n,0);
    assert.equal(parses,1);assert.equal(f.db.prepare('SELECT EnrichmentStatus FROM TrackedLeagueMatches').get().EnrichmentStatus,'not_applicable');
  }finally{f.close();}
});

test('long draft-only remakes are excluded regardless of lobby duration and retain their held draft',()=>{
  const f=fixture();try {
    const data={...payload(),duration:2841,game_mode:2,radiant_score:0,dire_score:0,version:22,
      picks_bans:Array.from({length:10},(_,i)=>({is_pick:true,hero_id:i+1,team:i<5?0:1,order:i}))};
    const result=importLeagueMatch(f.db,data,queued(f));
    assert.equal(result.remake,true);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchTeam').get().n,0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer').get().n,0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM SeriesMatch').get().n,0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM RemakeDraftSources').get().n,1);
  }finally{f.close();}
});

test('nightly cleanup revisits ready zero-score imports and removes their results while retaining drafts and live observations',async()=>{
  const f=fixture();try {
    const data={...payload(1,{complete:true}),duration:2841,game_mode:2,radiant_score:0,dire_score:0,
      players:payload(1,{complete:true}).players.map(p=>({...p,kills:0,deaths:0,assists:0})),
      picks_bans:Array.from({length:10},(_,i)=>({is_pick:true,hero_id:i+1,team:i<5?0:1,order:i}))};
    // Reproduce the old import: a long 0–0 lobby with ten zero-kill players
    // already has a complete warehouse record and a credited series result.
    const job=queued(f);
    importLeagueMatch(f.db,{...data,radiant_score:1},job);
    enrichLeagueMatch(f.db,data,job);
    f.db.exec("UPDATE MatchLeague SET DatePlayed='2020-01-01';INSERT INTO LiveMatchSnapshots(MatchId,LeagueId,SnapshotHash) VALUES(1,100,'original')");
    assert.equal(f.db.prepare('SELECT Status FROM MatchIngestionState WHERE MatchId=1').get().Status,'ready');
    assert.equal(f.db.prepare('SELECT Wins FROM LeagueStandings WHERE TeamId=1001').get().Wins,1);
    f.db.exec("INSERT INTO LiveMatchCurrentState(MatchId,LeagueId,SnapshotHash) VALUES(1,100,'live')");
    assert.deepEqual(nightlyMatchCandidates(f.db,100),[],'Nightly must not clean a game still being observed live');
    f.db.exec('DELETE FROM LiveMatchCurrentState');
    const [candidate]=nightlyMatchCandidates(f.db,100);assert.equal(candidate.MatchId,1);
    const revision=f.db.prepare('SELECT RequestedRevision FROM BettingRefreshState').get().RequestedRevision;
    enqueueLeagueMatch(f.db,1,100,{nightly:true});
    const results=await runResultBatch(f.db,{automatic:false,fetchImpl:async()=>({ok:true,json:async()=>data})});
    assert.equal(results[0].remake,true);
    for(const table of ['MatchTeam','MatchPlayer','MatchTeamPlayer','MatchLeague','SeriesMatch','PickInfo',
      'MatchIngestionState','MatchSourceResponses','MatchPlayerTimeline','MatchTeamTimeline']) {
      assert.equal(f.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE MatchId=1`).get().n,0,table);
    }
    assert.equal(f.db.prepare('SELECT ResultStatus FROM TrackedLeagueMatches WHERE MatchId=1').get().ResultStatus,'remake');
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM RemakeDraftSources').get().n,1);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM LiveMatchSnapshots').get().n,1);
    assert.equal(f.db.prepare('SELECT Wins FROM LeagueStandings WHERE TeamId=1001').get().Wins,0);
    assert.equal(f.db.prepare('SELECT Team1Wins+Team2Wins n FROM SeriesLifecycle LIMIT 1').get().n,0);
    assert.ok(f.db.prepare('SELECT RequestedRevision FROM BettingRefreshState').get().RequestedRevision>revision);
    assert.deepEqual(nightlyMatchCandidates(f.db,100),[]);
  }finally{f.close();}
});

test('zero scores alone mark a remake even for an existing import with different saved statistics',()=>{
  for(const details of [{},{version:undefined,players:undefined}]) {
    const f=fixture();try {
      const job=queued(f),data=payload(1,{complete:true});
      importLeagueMatch(f.db,data,job);enrichLeagueMatch(f.db,data,job);
      const result=importLeagueMatch(f.db,{...data,...details,radiant_score:0,dire_score:0},job);
      assert.equal(result.remake,true);
      assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer').get().n,0);
      assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchTeam').get().n,0);
      assert.equal(f.db.prepare('SELECT ResultStatus FROM TrackedLeagueMatches WHERE MatchId=1').get().ResultStatus,'remake');
    }finally{f.close();}
  }
});

test('a game with a nonzero score on either side remains a played game',()=>{
  for(const [radiant_score,dire_score] of [[1,0],[0,1]]) {
    const f=fixture();try {
      const data={...payload(1,{complete:true}),radiant_score,dire_score};
      const result=importLeagueMatch(f.db,data,queued(f));enrichLeagueMatch(f.db,data,queued(f));
      assert.equal(result.imported,true);
      assert.equal(f.db.prepare('SELECT COUNT(*) n FROM MatchPlayer').get().n,10);
      assert.deepEqual(nightlyMatchCandidates(f.db,100),[]);
    }finally{f.close();}
  }
});
