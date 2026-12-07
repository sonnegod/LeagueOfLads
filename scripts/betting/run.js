import 'dotenv/config';
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyticsPaths } from '../../analytics/config.js';
import { openAnalytics } from '../../analytics/store.js';
import { buildAnalytics } from '../../analytics/build.js';
import { BettingStore } from '../../betting/store.js';
import { ScheduleStore } from '../../betting/scheduleStore.js';
import { runBetting,settleOperationalChanges } from '../../betting/engine.js';
import {markBettingDirty} from '../../betting/refreshQueue.js';
import {bettingDatabasePath,localBettingTestMode} from '../../betting/localTestPolicy.js';
import {buildLocalTestInputs} from '../../betting/localTestInputs.js';
import {prepareLocalTestSeason} from '../../betting/prepareLocalTest.js';
import {buildHistoricalPricingInputs} from '../../betting/historicalPricing.js';
import {WORKER_BUSY_EXIT_CODE} from '../../betting/workerLock.js';
import {readCachedHistoricalPricing} from '../../betting/cachedPricing.js';
import {hasTable,resultsChanged} from '../../config/matchResultsSchema.js';

const paths=analyticsPaths();let bettingPath=null;
let league,betting,analytics,publicDb;
const args=process.argv.slice(2);let seasonId=null;let refresh=false;let init=false;let status=false;
let trackedRefresh=false;
let lockOwner=null;
let prepareTest=false,prepared=null,rebuildPreseason=false;
// --pending: consume already-requested work without requesting a new revision.
// Backstop launchers (API queue, results/Discord workers) use it; otherwise each
// busy launch during a long refresh bumped RequestedRevision, so the finishing
// refresh was always behind and another full rebuild started immediately.
let pendingOnly=false,nothingPending=false;
const workerStarted=performance.now();
try {
  for(let i=0;i<args.length;i++) {
    if(args[i]==='--refresh-analytics')refresh=true;
    else if(args[i]==='--pending')pendingOnly=true;
    else if(args[i]==='--rebuild-preseason')rebuildPreseason=true;
    else if(args[i]==='--init-only')init=true;
    else if(args[i]==='--status')status=true;
    else if(args[i]==='--prepare-local-test')prepareTest=true;
    else if(args[i]==='--help'){console.log('Usage: node scripts/betting/run.js [--init-only|--status|--refresh-analytics|--pending] [--rebuild-preseason] [--prepare-local-test --season-id id] [--season-id id] [--league-db path] [--analytics-db path] [--betting-db path]');process.exit(0);}
    else if(['--season-id','--league-db','--analytics-db','--betting-db'].includes(args[i])) {
      const flag=args[i];const value=args[++i];if(!value)throw new Error('Missing argument');
      if(flag==='--season-id'){seasonId=Number(value);if(!Number.isSafeInteger(seasonId)||seasonId<=0)throw new Error('Invalid season');}
      else if(flag==='--league-db')paths.league=resolve(value);
      else if(flag==='--analytics-db')paths.analytics=resolve(value);
      else bettingPath=resolve(value);
    } else throw new Error('Unknown option');
  }
  const localTesting=localBettingTestMode();
  if(prepareTest&&(!localTesting||!seasonId||init||status))throw new Error('Local test preparation needs test mode, --season-id and a normal refresh run');
  bettingPath=localTesting?bettingDatabasePath(paths.league,{...process.env,...(bettingPath?{BETTING_LOCAL_TEST_DB:bettingPath}:{})})
    :bettingPath||bettingDatabasePath(paths.league);
  if(new Set([paths.league,paths.analytics,bettingPath].map(p=>p.toLowerCase())).size!==3)throw new Error('Database paths must be different');
  if(!existsSync(paths.league))throw new Error('League database is missing');
  league=new Database(paths.league,{fileMustExist:true});league.pragma('busy_timeout = 5000');
  const schedules=new ScheduleStore(league);
  if(prepareTest)prepared=prepareLocalTestSeason(schedules,seasonId);
  let requestedRevision;
  if(!status&&!init&&!seasonId) {
    const state=league.transaction(()=>{
      if(!pendingOnly)markBettingDirty(league,new Date(),{refreshAnalytics:refresh});
      const current=league.prepare('SELECT RequestedRevision,AnalyticsRequestedRevision,CompletedRevision FROM BettingRefreshState WHERE Id=1').get();
      if(pendingOnly&&current.RequestedRevision<=current.CompletedRevision)return null;
      league.prepare('UPDATE BettingRefreshState SET LastAttemptAtUtc=? WHERE Id=1').run(new Date().toISOString());
      return current;
    }).immediate();
    if(!state)nothingPending=true;
    else {
      // Corrections require fresh canonical facts, even when this worker was
      // launched without a flag. Capture both the mode and covered revision in one
      // transaction so a concurrent correction cannot be acknowledged unseen.
      refresh ||= state.AnalyticsRequestedRevision>state.CompletedRevision;
      requestedRevision=state.RequestedRevision;trackedRefresh=true;
    }
  }else requestedRevision=league.prepare('SELECT RequestedRevision FROM BettingRefreshState WHERE Id=1').get().RequestedRevision;
  betting=new Database(bettingPath);betting.pragma('journal_mode = WAL');
  const book=new BettingStore(betting);
  if(status)console.log(JSON.stringify({localTesting,jobs:betting.prepare('SELECT JobId,Status,StartedAtUtc,CompletedAtUtc,MarketsOpened,MarketsSettled,IssueCode FROM BettingJobs ORDER BY JobId DESC LIMIT 5').all(),
    markets:betting.prepare('SELECT SeasonId,Status,COUNT(*) AS count FROM BettingMarkets GROUP BY SeasonId,Status').all()},null,2));
  else if(init)console.log('Schedule and Betting migrations complete. Legacy tables are preserved.');
  else if(nothingPending)console.log('No pending betting refresh.');
  else {
    // Serialize the whole derived refresh, before any Analytics publication.
    lockOwner=book.acquireLock();
    if(!lockOwner)throw Object.assign(new Error('Another betting worker is running'),{code:'BETTING_WORKER_BUSY'});
    settleOperationalChanges(book,league,seasonId);
    if(refresh){
      analytics=openAnalytics(paths.analytics);
      if(existsSync(paths.public))publicDb=new Database(paths.public,{readonly:true,fileMustExist:true});
      buildAnalytics({analytics,league,publicDb,firstSeasonId:process.env.ANALYTICS_FIRST_SEASON_ID||null});
    } else {
      if(!existsSync(paths.analytics))throw new Error('Build Analytics before running Betting');
      analytics=new Database(paths.analytics,{readonly:true,fileMustExist:true});
    }
    const result=runBetting({book,league,analytics,schedules,seasonId,lockOwner,preservePreseason:!rebuildPreseason,refreshSavedInputs:refresh,
      historicalInputBuilder:localTesting?null:(inputs,now)=>{
        const cached=readCachedHistoricalPricing(book,league,inputs.season.SeasonId,schedules.setup(inputs.season.SeasonId));
        if(cached&&!rebuildPreseason)return cached;
        const hasPreseason=book.db.prepare('SELECT 1 FROM BettingMarkets WHERE SeasonId=? AND EventId IS NULL LIMIT 1').get(inputs.season.SeasonId);
        if(!refresh&&!rebuildPreseason&&hasPreseason)return {validation:{validated:false,reason:'saved_pricing_inputs_need_refresh'}};
        return buildHistoricalPricingInputs(league,inputs,now);
      },
      localTestInputBuilder:localTesting?(inputs,now)=>buildLocalTestInputs(league,inputs,now):null});
    if((result.marketsOpened||result.marketsSettled)&&hasTable(league,'MatchResultsState'))resultsChanged(league);
    console.log(JSON.stringify({...result,localTesting,...(prepared?{prepared}:{}),resources:{elapsedMs:Math.round(performance.now()-workerStarted),
      peakRssBytes:process.resourceUsage().maxRSS*1024,heapUsedBytes:process.memoryUsage().heapUsed}},null,2));
    if(!seasonId)league.prepare(`UPDATE BettingRefreshState SET CompletedRevision=MAX(CompletedRevision,?),LastCompletedAtUtc=?,
      ConsecutiveFailures=0,LastErrorCode=NULL,NextRetryAtUtc=NULL WHERE Id=1`).run(requestedRevision,new Date().toISOString());
  }
}catch(error){
  if(error.code==='BETTING_WORKER_BUSY') {
    console.log('Betting refresh deferred: another worker is running. Pending updates remain queued.');
    process.exitCode=WORKER_BUSY_EXIT_CODE;
  }else {
    if(trackedRefresh)try{league.prepare("UPDATE BettingRefreshState SET LastErrorCode='refresh_failed',ConsecutiveFailures=ConsecutiveFailures+1 WHERE Id=1").run();}catch{}
    console.error('Betting job failed:',error.message);process.exitCode=1;
  }
}
finally{
  if(lockOwner)betting?.prepare('DELETE FROM BettingWorkerLock WHERE Owner=?').run(lockOwner);
  publicDb?.close();analytics?.close();betting?.close();league?.close();
}
