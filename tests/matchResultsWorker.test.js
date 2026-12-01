import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {ensureMatchResultsSchema} from '../config/matchResultsSchema.js';
import {runResultsWorkerCycle} from '../config/matchResultsWorker.js';
import {releaseResultsWorker} from '../config/matchResultsOwnership.js';
import {claimResultJob} from '../config/matchResults.js';

const start=new Date('2026-12-01T15:00:00Z');
const busy=()=>Object.assign(new Error('database is locked'),{code:'SQLITE_BUSY'});
function fixture({pending=false}={}){
  const db=new Database(':memory:');ensureMatchResultsSchema(db);
  db.exec(`CREATE TABLE LeagueInfo(LeagueId INTEGER PRIMARY KEY,Active INTEGER);
    INSERT INTO LeagueInfo VALUES(100,1);
    CREATE TABLE BettingRefreshState(Id INTEGER PRIMARY KEY,RequestedRevision INTEGER,CompletedRevision INTEGER);
    INSERT INTO BettingRefreshState VALUES(1,0,0);`);
  if(pending)db.prepare(`INSERT INTO TrackedLeagueMatches(MatchId,LeagueId,Stage,FirstSeenAt,LastSeenAt,ResultStatus,
    ManualRequested,WorkerEligible) VALUES(1,100,'g',?,?,'pending',1,1)`).run(start.toISOString(),start.toISOString());
  const errors=[];
  return {db,errors,options:{now:()=>start,runBatch:async()=>[],retryOptions:{attempts:2,delayMs:0},onError:error=>errors.push(error.message),onResults:()=>{}}};
}

test('a busy ownership release returns a retry delay and leaves the manual import recoverable after lease expiry',async()=>{
  const f=fixture({pending:true});try{
    let releases=0;
    const delay=await runResultsWorkerCycle(f.db,{...f.options,owner:'blocked',release:()=>{releases++;throw busy();}});
    assert.equal(delay,15000);assert.equal(releases,2);
    assert.match(f.errors[0],/Could not release results worker lock/);
    assert.equal(f.db.prepare('SELECT ManualRequested FROM TrackedLeagueMatches').get().ManualRequested,1);
    assert.equal(f.db.prepare('SELECT Owner FROM MatchResultsRunLock').get().Owner,'blocked');
    let processed=0;const later=new Date(+start+181000);
    await runResultsWorkerCycle(f.db,{...f.options,now:()=>later,runBatch:async db=>{
      const job=claimResultJob(db,'replacement',later);assert.equal(job.MatchId,1);processed++;
      db.exec("UPDATE TrackedLeagueMatches SET ResultStatus='imported',EnrichmentStatus='ready'");return [{imported:true}];
    }});
    assert.equal(processed,1);
    assert.equal(f.db.prepare('SELECT Owner FROM MatchResultsRunLock').get().Owner,null);
    assert.equal(f.db.prepare('SELECT LastError FROM MatchResultsState').get().LastError,null);
  }finally{f.db.close();}
});

test('a short release collision retries successfully without leaving an error or held lease',async()=>{
  const f=fixture();try{
    let releases=0;
    assert.equal(await runResultsWorkerCycle(f.db,{...f.options,release:(db,owner)=>{
      if(++releases===1)throw busy();releaseResultsWorker(db,owner);
    }}),60000);
    assert.equal(releases,2);assert.deepEqual(f.errors,[]);
    assert.equal(f.db.prepare('SELECT Owner FROM MatchResultsRunLock').get().Owner,null);
    assert.equal(f.db.prepare('SELECT LastSuccessAt FROM MatchResultsState').get().LastSuccessAt,start.toISOString());
  }finally{f.db.close();}
});

test('failure to record an error cannot escape the cycle or stop the next check',async()=>{
  const f=fixture();try{
    const prepare=f.db.prepare.bind(f.db);let blocked=true,errorWrites=0;
    f.db.prepare=sql=>{
      if(blocked&&sql==='UPDATE MatchResultsState SET LastError=? WHERE Id=1')return {run(){errorWrites++;throw busy();}};
      return prepare(sql);
    };
    assert.equal(await runResultsWorkerCycle(f.db,{...f.options,runBatch:async()=>{throw busy();}}),15000);
    assert.equal(errorWrites,2);
    assert.match(f.errors[0],/database is locked/);assert.match(f.errors[1],/Could not record/);
    assert.equal(f.db.prepare('SELECT Owner FROM MatchResultsRunLock').get().Owner,null);
    blocked=false;
    assert.equal(await runResultsWorkerCycle(f.db,f.options),60000);
    assert.equal(f.db.prepare('SELECT LastError FROM MatchResultsState').get().LastError,null);
  }finally{f.db.close();}
});

test('a worker paused by nightly does not attempt an ownership release it does not own',async()=>{
  const f=fixture({pending:true});try{
    const until=new Date(+start+180000).toISOString();
    f.db.prepare("UPDATE MatchResultsRunLock SET Owner='nightly',Mode='nightly',LeaseUntil=?,RequestUntil=? WHERE Id=1").run(until,until);
    let releases=0,batches=0;
    assert.equal(await runResultsWorkerCycle(f.db,{...f.options,runBatch:async()=>{batches++;return [];},release:()=>{releases++;throw busy();}}),60000);
    assert.equal(batches,0);assert.equal(releases,0);assert.deepEqual(f.errors,[]);
    assert.equal(f.db.prepare('SELECT Owner FROM MatchResultsRunLock').get().Owner,'nightly');
    assert.equal(f.db.prepare('SELECT ManualRequested FROM TrackedLeagueMatches').get().ManualRequested,1);
    assert.equal(f.db.prepare('SELECT LastTickAt FROM MatchResultsState').get().LastTickAt,start.toISOString());
  }finally{f.db.close();}
});

test('failed derived refresh retains its revision and releases ownership for the following successful cycle',async()=>{
  const f=fixture();try{
    f.db.exec('UPDATE MatchResultsState SET Revision=3,DerivedRevision=1; UPDATE BettingRefreshState SET RequestedRevision=2,CompletedRevision=1');
    assert.equal(await runResultsWorkerCycle(f.db,{...f.options,refresh:async()=>{throw new Error('Refresh deferred');}}),15000);
    assert.equal(f.db.prepare('SELECT DerivedRevision FROM MatchResultsState').get().DerivedRevision,1);
    assert.equal(f.db.prepare('SELECT Owner FROM MatchResultsRunLock').get().Owner,null);
    let refreshed=0;
    await runResultsWorkerCycle(f.db,{...f.options,refresh:async()=>{refreshed++;f.db.exec('UPDATE BettingRefreshState SET CompletedRevision=RequestedRevision');}});
    assert.equal(refreshed,1);
    assert.equal(f.db.prepare('SELECT DerivedRevision FROM MatchResultsState').get().DerivedRevision,3);
    assert.equal(f.db.prepare('SELECT LastError FROM MatchResultsState').get().LastError,null);
  }finally{f.db.close();}
});
