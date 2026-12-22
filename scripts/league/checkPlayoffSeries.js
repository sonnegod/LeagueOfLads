import db from '../../database.js';
import {refreshSeriesLifecycle,advanceCompletedPlayoffSeries,currentLeagueStage,repairPlayoffSeriesStage} from '../../config/seriesLifecycle.js';
import {ScheduleStore} from '../../betting/scheduleStore.js';
import {reconcilePlayoffMatchups} from '../../config/playoffMatchupRepair.js';
const args=process.argv.slice(2);
const leagueId=db.getActiveLeague()?.[0]?.LeagueId;
if(args.length) {
  const seriesId=Number(args[1]);
  if(args.length!==2||args[0]!=='--repair-series'||!Number.isSafeInteger(seriesId)||seriesId<=0)
    throw new Error('Usage: node scripts/league/checkPlayoffSeries.js [--repair-series SERIES_ID]');
  const report=reconcilePlayoffMatchups(db.db,new ScheduleStore(db.db),new Date(),seriesId);
  if(report.skipped.length)throw new Error(report.skipped[0].reason);
  const state=repairPlayoffSeriesStage(db.db,seriesId);
  console.log(`Playoff series ${seriesId}: ${state.Team1Wins}-${state.Team2Wins} (${state.Status}, BO${state.BestOf}).`);
} else if(leagueId&&currentLeagueStage(db.db,leagueId)==='p') {
  const report=reconcilePlayoffMatchups(db.db,new ScheduleStore(db.db));
  if(report.repaired.length||report.skipped.length)console.log('Playoff matchup reconciliation',report);
  for(const row of db.db.prepare("SELECT SeriesId FROM SeriesInfo WHERE LeagueId=? AND Stage='p'").all(leagueId))refreshSeriesLifecycle(db.db,row.SeriesId);
  db.db.transaction(()=>advanceCompletedPlayoffSeries(db.db,leagueId)).immediate();
  console.log('Playoff bracket updated using verified completed series.');
}else console.log('Not in playoffs, ending job');
