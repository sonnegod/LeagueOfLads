import {ensureMatchResultsSchema,hasTable,resultsChanged} from './matchResultsSchema.js';
import {repairPlayoffSeriesStage,seriesFormat} from './seriesLifecycle.js';
import {markBettingDirty} from '../betting/refreshQueue.js';
import {playoffMatches} from '../shared/playoffBracket.js';

const matchDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'});
const sameTeams=(s,a,b)=>s.Team1===a&&s.Team2===b||s.Team1===b&&s.Team2===a;

// Catch up even when the live game has disappeared and no new result is due.
// A saved group fixture alone is never evidence that a series was a playoff.
export function reconcilePlayoffMatchups(db,schedules,now=new Date(),onlySeriesId=null) {
  const repaired=[],skipped=[];
  if(!['LeagueInfo','LeagueStageBoundaries','PlayoffBracket','SeriesInfo','SeriesMatch','MatchLeague','MatchTeam'].every(name=>hasTable(db,name))
    ||!db.pragma('table_info(MatchTeam)').some(column=>column.name==='StartTimeUtc'))
    return {repaired,skipped};
  ensureMatchResultsSchema(db);
  const candidates=db.prepare(`SELECT s.*,l.BestOf,l.BracketMatchId,b.TieBreakerEndMatchId cutoff
    FROM SeriesInfo s JOIN LeagueInfo i USING(LeagueId) JOIN LeagueStageBoundaries b USING(LeagueId)
    JOIN PlayoffBracket p USING(LeagueId) JOIN SeriesLifecycle l USING(SeriesId)
    WHERE i.Active=1 AND b.GroupEndMatchId>0 AND b.TieBreakerEndMatchId>=b.GroupEndMatchId
      AND s.Stage IN ('g','p') AND l.BestOf IN (2,3)
      AND (EXISTS(SELECT 1 FROM TrackedLeagueMatches t WHERE t.SeriesId=s.SeriesId AND t.MatchId>b.TieBreakerEndMatchId)
        OR EXISTS(SELECT 1 FROM SeriesMatch m WHERE m.SeriesId=s.SeriesId AND m.MatchId>b.TieBreakerEndMatchId))`);
  const games=db.prepare(`SELECT ids.MatchId,t.LeagueId trackedLeague,m.LeagueId recordedLeague,
      t.TeamRad,t.TeamDire,g.TeamRad rad,g.TeamDire dire,t.StartedAt,g.StartTimeUtc
    FROM (SELECT MatchId FROM TrackedLeagueMatches WHERE SeriesId=? UNION SELECT MatchId FROM SeriesMatch WHERE SeriesId=?) ids
    LEFT JOIN TrackedLeagueMatches t USING(MatchId) LEFT JOIN MatchLeague m USING(MatchId) LEFT JOIN MatchTeam g USING(MatchId)`);
  const fixtures=db.prepare(`SELECT e.* FROM ScheduledEvents e
    JOIN LeagueSeasons s USING(SeasonId) JOIN SeasonTeams a ON a.TeamSubmissionId=e.Team1Key AND a.SeasonId=e.SeasonId
    JOIN SeasonTeams b ON b.TeamSubmissionId=e.Team2Key AND b.SeasonId=e.SeasonId
    WHERE s.ExternalLeagueId=? AND e.Status NOT IN ('replaced','cancelled','forfeit')
      AND ((a.ExternalTeamId=? AND b.ExternalTeamId=?) OR (a.ExternalTeamId=? AND b.ExternalTeamId=?))
      AND COALESCE(e.SourceMessageId,'') NOT LIKE 'local-test:%'`);
  db.transaction(()=>{
    const rows=candidates.all();
    for(const s of rows) {
      const id=s.SeriesId;
      if(onlySeriesId!==null&&onlySeriesId!==id)continue;
      try {
        // A savepoint isolates a disputed matchup from the rest of the bracket.
        db.transaction(()=>{
          const records=games.all(id,id);
          const first=Math.min(...records.map(g=>g.StartTimeUtc?g.StartTimeUtc*1000:Date.parse(g.StartedAt)).filter(Number.isFinite));
          const events=fixtures.all(s.LeagueId,s.Team1,s.Team2,s.Team2,s.Team1).filter(e=>
            e.SeriesId===id||!e.SeriesId&&['started','scheduled'].includes(e.Status)&&Number.isFinite(first)
              &&Math.abs(Date.parse(e.ScheduledStartUtc)-first)<=12*3600000&&matchDay.format(new Date(e.ScheduledStartUtc))===s.DateCreated);
          const [event]=events;
          const stale=event?.BestOf===2&&['regular','playoff'].includes(event.Stage);
          if(s.BestOf!==2&&!stale)return;
          if(records.some(g=>g.MatchId<=s.cutoff||[g.trackedLeague,g.recordedLeague].some(league=>league!=null&&league!==s.LeagueId)
            ||g.TeamRad!=null&&!sameTeams(s,g.TeamRad,g.TeamDire)||g.rad!=null&&!sameTeams(s,g.rad,g.dire)))
            throw new Error('Games cross stages, leagues or teams.');
          const format=seriesFormat(db,s.LeagueId,'p',[s.Team1,s.Team2],null,id);
          const bracket=JSON.parse(db.prepare('SELECT PlayoffStructure FROM PlayoffBracket WHERE LeagueId=?').get(s.LeagueId).PlayoffStructure);
          const match=playoffMatches(bracket).find(m=>String(m.id)===format.bracketMatchId);
          if(!match||format.bestOf!==3||bracket.grandFinals?.includes(match)||match.resultSource==='manual'&&!match.seriesId)
            throw new Error('No unique ordinary playoff match without a manual override.');
          if(rows.some(other=>other.SeriesId!==id&&other.LeagueId===s.LeagueId&&sameTeams(other,s.Team1,s.Team2)
            &&(!other.BracketMatchId||other.BracketMatchId===format.bracketMatchId)))
            throw new Error('Multiple series could claim this matchup.');
          const link=stale&&events.length===1&&(event.SeriesId===id||!db.prepare('SELECT 1 FROM ScheduledEvents WHERE SeriesId=?').get(id));
          if(!link&&s.BestOf!==2)return;
          if(link) {
            db.prepare(`UPDATE ScheduledEvents SET Stage='playoff',BestOf=3,SeriesId=?,Revision=Revision+1,UpdatedAtUtc=?
              WHERE EventId=?`).run(id,now.toISOString(),event.EventId);
          }
          const state=repairPlayoffSeriesStage(db,id,now);
          if(state.BestOf!==3||state.BracketMatchId!==format.bracketMatchId||state.Status==='needs_review')
            throw new Error('Series conflicts with the playoff matchup.');
          if(link) {
            // An apparent 1–1 BO2 completion still needs game three.
            if(event.Status!=='needs_review')db.prepare('UPDATE ScheduledEvents SET Status=? WHERE EventId=?')
              .run(state.Status==='completed'?'completed':'started',event.EventId);
            schedules.revision(event.EventId,null,'Verified BO3 playoff matchup for series '+id);
            db.prepare("UPDATE TrackedLeagueMatches SET Stage='p',EventId=? WHERE SeriesId=?").run(event.EventId,id);
            if(s.Stage==='p'&&s.BestOf===3) {
              resultsChanged(db);
              markBettingDirty(db,now,{refreshAnalytics:true});
            }
          }
          repaired.push({seriesId:id,eventId:state.EventId,matchId:format.bracketMatchId});
        })();
      }catch(error){skipped.push({seriesId:id,reason:error.message});}
    }
  }).immediate();
  return {repaired,skipped};
}
