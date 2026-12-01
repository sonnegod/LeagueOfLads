import {randomUUID} from 'node:crypto';
import {runResultBatch,resultWorkerPollDelay} from './matchResults.js';
import {acquireResultsWorker,renewResultsRun,ownsResultsRun,releaseResultsWorker} from './matchResultsOwnership.js';
import {withSqliteBusyRetry} from './warehouseConnection.js';

// One cycle returns the next delay even if the database is busy while recording
// an error or releasing ownership. Cleanup must never stop the polling loop.
export async function runResultsWorkerCycle(db,{now=()=>new Date(),owner=randomUUID(),runBatch=runResultBatch,
  refresh=async()=>{},release=releaseResultsWorker,retryOptions,
  onError=error=>console.error('Results worker:',error.message),onResults=results=>console.log(JSON.stringify({processed:results.length,results})),
}={}) {
  const retry=operation=>withSqliteBusyRetry(operation,retryOptions);
  let nextCheck=60000,heartbeat,acquired=false;
  async function failure(error){
    nextCheck=15000;onError(error);
    try{await retry(()=>db.prepare('UPDATE MatchResultsState SET LastError=? WHERE Id=1').run(error.message));}
    catch(recordError){onError(new Error('Could not record results worker error: '+recordError.message));}
  }
  try{
    await retry(()=>db.prepare('UPDATE MatchResultsState SET LastTickAt=? WHERE Id=1').run(now().toISOString()));
    acquired=await retry(()=>acquireResultsWorker(db,owner,now()));
    if(acquired){
      heartbeat=setInterval(()=>{try{renewResultsRun(db,owner,now());}catch{/* The next heartbeat retries a short busy write. */}},30000);
      const results=await runBatch(db);
      if(!ownsResultsRun(db,owner,now()))throw new Error('Results cycle lost ownership; deferring derived updates');
      const state=db.prepare('SELECT Revision,DerivedRevision FROM MatchResultsState WHERE Id=1').get();
      const pending=db.prepare('SELECT RequestedRevision,CompletedRevision FROM BettingRefreshState WHERE Id=1').get();
      if(state.Revision>state.DerivedRevision&&pending.RequestedRevision>pending.CompletedRevision)await refresh();
      await retry(()=>db.prepare('UPDATE MatchResultsState SET DerivedRevision=MAX(DerivedRevision,?),LastSuccessAt=?,LastError=NULL WHERE Id=1')
        .run(state.Revision,now().toISOString()));
      if(results.length)onResults(results);
    }
    nextCheck=resultWorkerPollDelay(db,now());
  }catch(error){await failure(error);}
  finally{
    clearInterval(heartbeat);
    if(acquired)try{await retry(()=>release(db,owner));}
    catch(error){await failure(new Error('Could not release results worker lock: '+error.message));}
  }
  return nextCheck;
}
