import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyticsPaths } from '../analytics/config.js';
import { BettingStore } from './store.js';
import { ScheduleStore } from './scheduleStore.js';
import { fixtureGuard,seasonGuard,settleOperationalChanges } from './engine.js';
import {createRefreshQueue} from './refreshQueue.js';
import {localBettingTestMode} from './localTestPolicy.js';
import {reconcilePlayoffMatchups} from '../config/playoffMatchupRepair.js';

let refreshQueue=null;
export function queueBettingRefresh(markDirty=true) {
  refreshQueue?.request(markDirty);
}
export function mutationRefresh(req,res,next) {
  if(req.method==='PUT'&&/^\/rosters\/seasons\/\d+\/captain\/?$/.test(req.path))return next();
  if(/^\/rosters\/replacement-requests\/\d+\/decision\/?$/.test(req.path))return next();
  if(/^\/matches\/seasons\/\d+\/captain-requests\/\d+\/decision\/?$/.test(req.path))return next();
  if(/^\/betting\/seasons\/\d+\/preview\/?$/.test(req.path))return next();
  if(['POST','PUT','PATCH','DELETE'].includes(req.method))res.once('finish',()=>{if(res.statusCode>=200&&res.statusCode<300)queueBettingRefresh();});
  next();
}
export function createBettingRuntime(league,betting,audit=()=>{}) {
  localBettingTestMode();
  const paths=analyticsPaths();
  let book;
  const schedules=new ScheduleStore(league,{audit,changed:seasonId=>{
    if(book&&!league.inTransaction)settleOperationalChanges(book,league,seasonId);
    queueBettingRefresh();
  }});
  refreshQueue?.dispose();
  refreshQueue=createRefreshQueue({db:league,launch:()=>spawn(process.execPath,
    [fileURLToPath(new URL('../scripts/betting/run.js',import.meta.url)),'--pending'],{windowsHide:true,stdio:'ignore',env:process.env})});
  book=new BettingStore(betting,{eventGuard:(eventId,market)=>fixtureGuard(league,eventId,market),
    seasonGuard:(seasonId,market)=>seasonGuard(league,paths.analytics,seasonId,market)});
  const report=reconcilePlayoffMatchups(league,schedules);
  if(report.repaired.length||report.skipped.length)console.log('Playoff matchup reconciliation',report);
  refreshQueue.resume();
  return {book,schedules,analyticsPath:paths.analytics};
}
