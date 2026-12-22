import express from 'express';
import {scheduleDefaults} from '../config/scheduleFormats.js';
import {finalFormats} from '../shared/fixtureFormats.js';
import {fetchOpenDota,openDotaBudgetStatus} from '../config/openDotaClient.js';
import {ensureMatchResultsSchema,resultsChanged} from '../config/matchResultsSchema.js';
import {enqueueLeagueMatch} from '../config/matchResults.js';
import {refreshSeriesLifecycle,advanceCompletedPlayoffSeries} from '../config/seriesLifecycle.js';
import {markBettingDirty} from '../betting/refreshQueue.js';
import {fail} from '../betting/scheduleStore.js';
import {parseScheduleTime} from '../betting/scheduleParser.js';
import {requestAccountId} from './utility/requestAccountId.js';
import {archiveRemakeDraft,heldRemakeDrafts,heldRemakeDraft,canonicalDraftTarget,linkRemakeDraft,linkMatchingRemakeDraft,discardHeldRemakeDraft} from '../config/remakeDrafts.js';

const positive=value=>/^\d+$/.test(String(value))&&Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):null;
const endpoint=fn=>(req,res)=>{
  const report=error=>{
    if(error.status)return res.status(error.status).json({error:error.message,code:error.code});
    console.error('Match administration request failed:',error.code||'internal');
    return res.status(500).json({error:'Match administration request failed'});
  };
  try{const result=fn(req,res);return result?.then?result.catch(report):result;}catch(error){return report(error);}
};

// Mounted behind checkAdmin. Scheduling access does not grant betting management.
export function createAdminMatchRouter({league,schedules,captainSchedules,includeLocalTests=false,loadDraft=async id=>{
  const response=await fetchOpenDota(`https://api.opendota.com/api/matches/${id}`,{db:league,signal:AbortSignal.timeout(20000)});
  if(!response.ok)fail('Could not retrieve the draft match from OpenDota. Try again later.',502);
  return response.json();
}}) {
  const router=express.Router();
  ensureMatchResultsSchema(league);
  router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
  router.get('/imports',endpoint((req,res)=>res.json({
    settings:league.prepare('SELECT * FROM MatchResultsSettings WHERE Id=1').get(),budget:openDotaBudgetStatus(league),
    worker:league.prepare('SELECT * FROM MatchResultsState WHERE Id=1').get(),
    coordination:league.prepare('SELECT Mode,LeaseUntil,RequestUntil FROM MatchResultsRunLock WHERE Id=1').get(),
    jobs:league.prepare(`SELECT t.*,s.BestOf,s.Status SeriesStatus FROM TrackedLeagueMatches t LEFT JOIN SeriesLifecycle s USING(SeriesId)
      WHERE t.ResultStatus IN ('pending','needs_review') OR (t.ResultStatus IN ('imported','remake') AND t.EnrichmentStatus NOT IN ('ready','not_applicable'))
        OR (t.SeriesId IS NULL AND t.LastError IS NOT NULL) OR s.Status IN ('needs_format','needs_review') ORDER BY t.LastAttemptAt DESC,t.MatchId DESC LIMIT 50`).all()})));
  router.put('/imports/settings',endpoint((req,res)=>{
    const {enabled,playoffBestOf,grandFinalBestOf,revision}=req.body||{};
    if(typeof enabled!=='boolean'||Number(playoffBestOf)!==3||grandFinalBestOf!==null&&!finalFormats.includes(Number(grandFinalBestOf)))fail('Playoffs use BO3. Choose a supported grand final format.');
    const updated=league.prepare('UPDATE MatchResultsSettings SET Enabled=?,PlayoffBestOf=?,GrandFinalBestOf=?,Revision=Revision+1 WHERE Id=1 AND Revision=?')
      .run(Number(enabled),Number(playoffBestOf),grandFinalBestOf===null?null:Number(grandFinalBestOf),Number(revision));
    if(!updated.changes)fail('Import settings changed. Refresh before saving.',409);
    schedules.audit('Automatic Match Imports',`Set automatic results processing ${enabled?'on':'off'}`);return res.json({saved:true});
  }));
  router.post('/imports/:matchId/retry',endpoint((req,res)=>{
    const matchId=positive(req.params.matchId),job=matchId&&league.prepare('SELECT * FROM TrackedLeagueMatches WHERE MatchId=?').get(matchId);
    if(!job)fail('Tracked match not found',404);
    enqueueLeagueMatch(league,matchId,job.LeagueId,{force:true});resultsChanged(league);
    schedules.audit('Match Import Retry',`Queued match ${matchId} for retrieval`);return res.json({queued:true});
  }));
  router.post('/imports',endpoint((req,res)=>{
    const matchId=positive(req.body?.matchId),seasonId=positive(req.body?.seasonId);
    const season=seasonId&&league.prepare('SELECT ExternalLeagueId FROM LeagueSeasons WHERE SeasonId=?').get(seasonId);
    if(!matchId||!season||!league.prepare('SELECT 1 FROM LeagueInfo WHERE LeagueId=? AND Active=1').get(season.ExternalLeagueId))fail('Select the active league and a valid match ID');
    enqueueLeagueMatch(league,matchId,season.ExternalLeagueId,{force:true});resultsChanged(league);
    schedules.audit('Match Import Requested',`Queued match ${matchId} for active league ${season.ExternalLeagueId}`);return res.json({queued:true});
  }));
  router.put('/imports/series/:seriesId/format',endpoint((req,res)=>{
    const seriesId=positive(req.params.seriesId),bestOf=Number(req.body?.bestOf);
    if(![1,2,...finalFormats].includes(bestOf))fail('Select a supported series format');
    const source=league.prepare('SELECT * FROM SeriesInfo WHERE SeriesId=?').get(seriesId);
    if(!source)fail('Series not found',404);
    if(!(source.Stage==='g'?[2]:source.Stage==='t'?[1,3]:finalFormats).includes(bestOf))fail('Choose the format supported by this stage');
    const event=league.prepare("SELECT * FROM ScheduledEvents WHERE SeriesId=? AND Status NOT IN ('replaced','cancelled','forfeit')").get(seriesId);
    if(event&&event.BestOf!==bestOf)fail('Update the scheduled fixture format first so its betting rules match.',409);
    refreshSeriesLifecycle(league,seriesId);
    league.prepare("UPDATE SeriesLifecycle SET BestOf=?,FormatSource='admin' WHERE SeriesId=?").run(bestOf,seriesId);
    refreshSeriesLifecycle(league,seriesId);advanceCompletedPlayoffSeries(league,source.LeagueId);resultsChanged(league);
    markBettingDirty(league,new Date(),{refreshAnalytics:true});schedules.audit('Series Format',`Set series ${seriesId} to BO${bestOf}`);
    return res.json({saved:true});
  }));
  router.post('/held-drafts/import',endpoint(async(req,res)=>{
    const sourceId=positive(req.body?.sourceMatchId),sid=positive(req.body?.seasonId);
    if(!sourceId||!sid)fail('Select a season and draft match ID');
    const season=league.prepare('SELECT ExternalLeagueId FROM LeagueSeasons WHERE SeasonId=?').get(sid);
    if(!season?.ExternalLeagueId)fail('Season is not linked to a league');
    const data=await loadDraft(sourceId);
    if(data?.match_id!==sourceId||data.leagueid!==season.ExternalLeagueId)fail('Draft match does not belong to the selected league');
    const result=league.transaction(()=>{
      if(league.prepare('SELECT 1 FROM MatchTeam WHERE MatchId=?').get(sourceId))fail('This draft source is still recorded as a played match. Remove that record first.',409);
      const source=archiveRemakeDraft(league,data);
      if(!source)fail('This held draft was deleted and will not be reimported.',409);
      const existing=league.prepare('SELECT MatchId FROM MatchDraftSources WHERE SourceMatchId=?').get(sourceId);
      if(existing)return {held:false,matchId:existing.MatchId};
      const held=heldRemakeDrafts(league,source.leagueId).find(draft=>draft.sourceMatchId===sourceId);
      if(held?.candidates.length===1){
        const matchId=held.candidates[0].matchId;
        const linked=linkMatchingRemakeDraft(league,matchId,canonicalDraftTarget(league,matchId,source.leagueId));
        if(linked.status==='linked'){
          schedules.audit('Remake Draft Linked',`Imported draft ${sourceId} and linked it to played match ${matchId}`);
          return {held:false,matchId};
        }
      }
      schedules.audit('Remake Draft Held',`Imported draft ${sourceId} for review`);
      return {held:true};
    }).immediate();
    return res.json({...result,sourceMatchId:sourceId});
  }));
  router.get('/held-drafts',endpoint((req,res)=>{
    const sid=positive(req.query.seasonId);if(!sid)fail('Select a season');
    const season=league.prepare('SELECT ExternalLeagueId FROM LeagueSeasons WHERE SeasonId=?').get(sid);
    if(!season)fail('Season not found',404);
    return res.json({drafts:season.ExternalLeagueId?heldRemakeDrafts(league,season.ExternalLeagueId):[]});
  }));
  router.post('/held-drafts/:sourceId/link',endpoint((req,res)=>{
    const sourceId=positive(req.params.sourceId),matchId=positive(req.body?.matchId);
    if(!sourceId||!matchId)fail('Select a held draft and played match');
    const result=league.transaction(()=>{
      const source=heldRemakeDraft(league,sourceId);if(!source)fail('Held draft not found. Refresh the list.',404);
      const target=canonicalDraftTarget(league,matchId,source.leagueId);
      const result=linkRemakeDraft(league,source,matchId,target);
      schedules.audit('Remake Draft Linked',`Linked draft ${sourceId} to played match ${matchId}`);
      return {matchId:result.matchId,sourceMatchId:result.sourceMatchId,picks:result.picks,bans:result.bans};
    }).immediate();
    return res.json(result);
  }));
  router.delete('/held-drafts/:sourceId',endpoint((req,res)=>{
    const sourceId=positive(req.params.sourceId);if(!sourceId)fail('Invalid held draft');
    league.transaction(()=>{
      if(!heldRemakeDraft(league,sourceId))fail('Held draft not found. Refresh the list.',404);
      if(!discardHeldRemakeDraft(league,sourceId))fail('Held draft changed. Refresh the list.',409);
      schedules.audit('Remake Draft Deleted',`Deleted held draft ${sourceId}`);
    }).immediate();
    return res.json({deleted:true});
  }));
  router.get('/status',endpoint((req,res)=>{
    const requested=req.query.seasonId;
    if(requested!==undefined&&!positive(requested))fail('Invalid season');
    const sid=positive(requested)||league.prepare(`SELECT SeasonId FROM LeagueSeasons
      ORDER BY CASE WHEN Status!='ended' THEN 0 ELSE 1 END,ExternalLeagueId DESC NULLS LAST,SeasonId DESC LIMIT 1`).get()?.SeasonId||null;
    const season=sid?league.prepare('SELECT SeasonId,LeagueName,Status,ExternalLeagueId FROM LeagueSeasons WHERE SeasonId=?').get(sid):null;
    if(sid&&!season)fail('Season not found',404);
    return res.json({localTesting:includeLocalTests,
      season:season?{seasonId:sid,name:season.LeagueName,status:season.Status,leagueId:season.ExternalLeagueId,defaults:scheduleDefaults(league,season)}:null,
      seasons:league.prepare('SELECT SeasonId,LeagueName,Status FROM LeagueSeasons ORDER BY ExternalLeagueId DESC NULLS LAST,SeasonId DESC LIMIT 30')
        .all().map(s=>({seasonId:s.SeasonId,name:s.LeagueName,status:s.Status})),
      teams:sid?schedules.teams(sid).map(t=>({teamKey:t.TeamSubmissionId,name:t.TeamName,teamId:t.ExternalTeamId})):[],
      events:sid?schedules.list(sid,{includeLocalTests}):[],
      ...(captainSchedules?{captainRequests:sid?captainSchedules.pending(sid):[]}:{}),
      messages:sid?league.prepare(`SELECT MessageId,ChannelId,AuthoredAtUtc,EditedAtUtc,Content,DisplayContent,ParseStatus,IssueCode,EventId,Deleted
        FROM ScheduleMessages WHERE ParseStatus='needs_review' AND Deleted=0 AND DismissedAtUtc IS NULL AND SeasonId=? ORDER BY LastSeenAtUtc DESC LIMIT 50`).all(sid):[],
      aliases:sid?league.prepare('SELECT RoleId,TeamSubmissionId FROM TeamDiscordAliases WHERE SeasonId=?').all(sid):[]});
  }));
  if(captainSchedules)router.post('/seasons/:seasonId/captain-requests/:requestId/decision',endpoint((req,res)=>{
    const seasonId=positive(req.params.seasonId),requestId=positive(req.params.requestId),actor=requestAccountId(req);
    if(!seasonId||!requestId)fail('Select a schedule request.');
    if(!actor)fail('Sign in to review this request.',401);
    return res.json(captainSchedules.decide(seasonId,requestId,req.body?.decision,actor));
  }));
  router.post('/seasons/:seasonId/events',endpoint((req,res)=>{
    const sid=positive(req.params.seasonId);if(!sid)fail('Invalid season');let parsed={};
    if(req.body?.localTime) {
      parsed=parseScheduleTime(req.body.localTime,new Date().toISOString(),60,{allowPast:!!req.body.eventId});
      if(parsed.error)fail(`Schedule needs correction: ${parsed.error}`);
    }
    const event=schedules.save(sid,{...req.body,...parsed},requestAccountId(req));
    return res.status(201).json({event});
  }));
  router.put('/seasons/:seasonId/aliases',endpoint((req,res)=>{
    const sid=positive(req.params.seasonId),team=positive(req.body?.teamKey),role=String(req.body?.roleId||'');
    if(!sid||!/^\d{15,22}$/.test(role)||!schedules.teams(sid).some(t=>t.TeamSubmissionId===team))fail('Select a season team and valid Discord role ID');
    league.prepare(`INSERT INTO TeamDiscordAliases VALUES (?,?,?) ON CONFLICT(SeasonId,RoleId) DO UPDATE SET TeamSubmissionId=excluded.TeamSubmissionId`).run(sid,role,team);
    schedules.audit('Schedule Role Linked',`Linked Discord role ${role} to team ${team}`);
    return res.json({saved:true});
  }));
  router.delete('/messages/:messageId',endpoint((req,res)=>{
    const messageId=req.params.messageId;if(!/^\d{1,22}$/.test(messageId))fail('Invalid scheduling post ID');
    league.transaction(()=>{
      const post=league.prepare('SELECT ParseStatus,Deleted,DismissedAtUtc FROM ScheduleMessages WHERE MessageId=?').get(messageId);
      if(!post)fail('Scheduling post not found',404);
      if(post.DismissedAtUtc)return;
      if(post.ParseStatus!=='needs_review'||post.Deleted)fail('This post is no longer awaiting review. Refresh the list.',409);
      const changed=league.prepare(`UPDATE ScheduleMessages SET ParseStatus='dismissed',DismissedAtUtc=?
        WHERE MessageId=? AND ParseStatus='needs_review' AND Deleted=0 AND DismissedAtUtc IS NULL`).run(new Date().toISOString(),messageId);
      if(!changed.changes)fail('Scheduling post changed. Refresh the review list.',409);
      schedules.audit('Schedule Review Deleted',`Removed scheduling post ${messageId} from review`);
    }).immediate();
    return res.json({deleted:true});
  }));
  router.post('/messages/:messageId/resolve',endpoint((req,res)=>{
    const event=schedules.get(positive(req.body?.eventId));if(!event)fail('Select a fixture');
    const post=league.prepare('SELECT SeasonId,Deleted,DismissedAtUtc FROM ScheduleMessages WHERE MessageId=?').get(req.params.messageId);
    if(!post)fail('Scheduling post not found',404);
    if(post.Deleted)fail('This scheduling post was deleted. Refresh the review list.',409);
    if(post.DismissedAtUtc)fail('This scheduling review entry was deleted. Refresh the review list.',409);
    if(post.SeasonId&&post.SeasonId!==event.SeasonId)fail('The fixture must belong to the scheduling post’s season');
    const changed=league.prepare("UPDATE ScheduleMessages SET EventId=?,SeasonId=?,ParseStatus='resolved',IssueCode=NULL WHERE MessageId=? AND Deleted=0 AND DismissedAtUtc IS NULL")
      .run(event.EventId,event.SeasonId,req.params.messageId);
    if(!changed.changes)fail('Scheduling post changed. Refresh the review list.',409);
    schedules.audit('Schedule Resolved',`Linked scheduling post ${req.params.messageId} to fixture ${event.EventId}`);
    return res.json({saved:true});
  }));
  return router;
}
