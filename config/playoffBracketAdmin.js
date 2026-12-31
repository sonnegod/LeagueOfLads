import {createHash} from 'node:crypto';
import {finalFormats} from '../shared/fixtureFormats.js';
import {playoffMatches,playoffResult,playoffFormat,playoffHasResult,playoffSources,resolvePlayoffProgression,generatePlayoffBracket,reversePlayoffDrops} from '../shared/playoffBracket.js';
import {hasTable,resultsChanged} from './matchResultsSchema.js';
import {refreshSeriesLifecycle,advanceCompletedPlayoffSeries,stageForLeagueMatch} from './seriesLifecycle.js';
import {markBettingDirty} from '../betting/refreshQueue.js';

const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const version=raw=>createHash('sha256').update(raw||'unpublished').digest('hex');
const identity=value=>value==null||value===''?null:Number(value);
const pathFields=['id','bracket','round','matchNum','winnerTo','winnerToSlot','loserTo','loserToSlot'];
const paths=matches=>matches.map(match=>pathFields.map(key=>match[key]??null));
const roundPaths=rounds=>rounds.map(round=>[round.round,paths(round.matches)]);
const shape=bracket=>JSON.stringify([roundPaths(bracket.upperBracket),roundPaths(bracket.lowerBracket),paths(bracket.grandFinals)]);
const samePair=(a,b,c,d)=>(a===c&&b===d)||(a===d&&b===c);

function validateRoundDueDates(dates,bracket) {
  if(dates==null)return {};
  if(typeof dates!=='object'||Array.isArray(dates))fail('Provide valid playoff round dates.');
  const roundKeys=new Set(['grand:1',...['upper','lower'].flatMap(kind=>
    bracket[`${kind}Bracket`].map(round=>`${kind}:${round.round}`))]);
  for(const [round,date] of Object.entries(dates)) {
    if(!roundKeys.has(round))fail('Choose a round in the official playoff bracket.');
    if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date.startsWith('0000')||
      !Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date) {
      fail('Choose a valid calendar date for each playoff round.');
    }
  }
  return dates;
}

export function playoffEntrants(db,leagueId) {
  const aliases=hasTable(db,'LeagueTeamNames');
  const rows=db.prepare(`SELECT p.TeamId,${aliases?'COALESCE(n.DisplayName,t.TeamName)':'t.TeamName'} TeamName,p.Seed,p.Bracket,
    g.GroupId,gn.GroupName FROM PlayoffSeeding p JOIN TeamInfo t USING(TeamId)
    LEFT JOIN LeagueGroups g ON g.LeagueId=p.LeagueId AND g.TeamId=p.TeamId
    LEFT JOIN GroupNames gn ON gn.LeagueId=g.LeagueId AND gn.GroupId=g.GroupId
    ${aliases?'LEFT JOIN LeagueTeamNames n ON n.LeagueId=p.LeagueId AND n.TeamId=p.TeamId':''}
    WHERE p.LeagueId=? AND p.UID=(SELECT MAX(UID) FROM PlayoffSeeding WHERE LeagueId=p.LeagueId AND TeamId=p.TeamId)
    ORDER BY p.Bracket DESC,p.Seed,p.TeamId`).all(leagueId);
  const stage=hasTable(db,'LeagueQualificationStages')?db.prepare('SELECT SnapshotJson,ResultsJson FROM LeagueQualificationStages WHERE LeagueId=?').get(leagueId):null;
  const recorded=stage?JSON.parse(stage.ResultsJson||stage.SnapshotJson).teams||[]:[];
  return rows.map(team=>{const source=recorded.find(item=>item.TeamId===team.TeamId);
    return {...team,GroupRank:source?.GroupRank||null,TiebreakerName:source?.TiebreakerName||null,TiebreakerRank:source?.TiebreakerId?source.Rank||null:null};});
}
export function readPlayoffBracket(db,leagueId) {
  const raw=db.prepare('SELECT PlayoffStructure FROM PlayoffBracket WHERE LeagueId=?').get(leagueId)?.PlayoffStructure;
  const bracket=raw?JSON.parse(raw):null,details={},result=playoffEntrants(db,leagueId),names=new Map(result.map(team=>[team.TeamId,team]));
  const defaults=hasTable(db,'MatchResultsSettings')?db.prepare('SELECT GrandFinalBestOf FROM MatchResultsSettings WHERE Id=1').get():null;
  const finals=bracket?.grandFinals||[];
  for(const match of playoffMatches(bracket)) {
    for(const slot of [1,2]) {const team=names.get(Number(match[`team${slot}Id`]));if(team){match[`team${slot}Name`]=String(team.TeamName);match[`team${slot}Seed`]=team.Seed;}}
    const lifecycle=hasTable(db,'SeriesLifecycle')?db.prepare(`SELECT l.*,s.Team1,s.Team2 FROM SeriesLifecycle l JOIN SeriesInfo s USING(SeriesId)
      WHERE s.LeagueId=? AND s.Stage='p' AND (l.SeriesId=? OR l.BracketMatchId=?) ORDER BY l.SeriesId DESC LIMIT 1`).get(leagueId,match.seriesId||null,String(match.id)):null;
    const fixture=hasTable(db,'ScheduledEvents')?db.prepare(`SELECT e.* FROM ScheduledEvents e JOIN LeagueSeasons s USING(SeasonId)
      JOIN SeasonTeams a ON a.TeamSubmissionId=e.Team1Key JOIN SeasonTeams b ON b.TeamSubmissionId=e.Team2Key
      WHERE s.ExternalLeagueId=? AND e.Stage='playoff' AND e.Status NOT IN ('cancelled','replaced','forfeit','needs_review')
      AND ((? IS NOT NULL AND e.SeriesId=?) OR (e.SeriesId IS NULL AND ((a.ExternalTeamId=? AND b.ExternalTeamId=?) OR (a.ExternalTeamId=? AND b.ExternalTeamId=?))))
      ORDER BY CASE WHEN e.SeriesId IS NOT NULL THEN 0 ELSE 1 END,e.ScheduledStartUtc LIMIT 2`).all(leagueId,lifecycle?.SeriesId||match.seriesId||null,lifecycle?.SeriesId||match.seriesId||null,
        match.team1Id||null,match.team2Id||null,match.team2Id||null,match.team1Id||null):[];
    const event=fixture.find(item=>item.SeriesId&&(item.SeriesId===lifecycle?.SeriesId||item.SeriesId===Number(match.seriesId)))||(fixture.length===1?fixture[0]:null);
    const connected=lifecycle&&samePair(lifecycle.Team1,lifecycle.Team2,Number(match.team1Id),Number(match.team2Id));
    const live=connected&&hasTable(db,'LiveMatchCurrentState')&&db.prepare(`SELECT 1 FROM LiveMatchCurrentState c
      JOIN TrackedLeagueMatches t USING(MatchId) WHERE t.SeriesId=? LIMIT 1`).get(lifecycle.SeriesId);
    details[match.id]={seriesId:connected?lifecycle.SeriesId:match.seriesId||null,
      bestOf:event?.BestOf||lifecycle?.BestOf||playoffFormat({...match,bracket:finals.some(final=>final.id===match.id)?'grand':match.bracket},defaults?.GrandFinalBestOf),
      ...(connected&&match.resultSource!=='manual'?{team1Score:Number(match.team1Id)===lifecycle.Team1?lifecycle.Team1Wins:lifecycle.Team2Wins,
        team2Score:Number(match.team1Id)===lifecycle.Team1?lifecycle.Team2Wins:lifecycle.Team1Wins,seriesStatus:lifecycle.Status}:{}),
      kickoff:event?.ScheduledStartUtc||null,live:Boolean(live),eventId:event?.EventId||null,
      ...(lifecycle&&!connected?{seriesStatus:'needs_review'}:{})};
  }
  return {leagueId,playoffBracket:bracket,revision:version(raw),matchDetails:details,result,grandFinalDefault:defaults?.GrandFinalBestOf||null};
}
function attachmentTarget(db,leagueId,match,seriesId,matches) {
  if(!Number.isSafeInteger(seriesId)||seriesId<=0)fail('Select a valid recorded series.');
  const series=db.prepare('SELECT * FROM SeriesInfo WHERE SeriesId=?').get(seriesId);
  if(!series||series.LeagueId!==leagueId)fail('The series must belong to this league.');
  if(!match.team1Id||!match.team2Id||!samePair(series.Team1,series.Team2,match.team1Id,match.team2Id))fail('The series must contain both teams in this matchup.');
  const lifecycle=db.prepare('SELECT * FROM SeriesLifecycle WHERE SeriesId=?').get(seriesId);
  if(matches.some(other=>other.id!==match.id&&Number(other.seriesId)===seriesId)||lifecycle?.BracketMatchId&&lifecycle.BracketMatchId!==String(match.id))
    fail('This series is already attached to another playoff match.',409);
  if(db.prepare(`SELECT 1 FROM SeriesLifecycle l JOIN SeriesInfo s USING(SeriesId)
    WHERE s.LeagueId=? AND l.BracketMatchId=? AND l.SeriesId<>?`).get(leagueId,String(match.id),seriesId))
    fail('This playoff match already has a recorded series.',409);
  const games=db.prepare(`SELECT ids.MatchId,m.TeamRad,m.TeamDire,ml.LeagueId RecordedLeagueId,t.LeagueId TrackedLeagueId
    FROM (SELECT MatchId FROM SeriesMatch WHERE SeriesId=? UNION SELECT MatchId FROM TrackedLeagueMatches WHERE SeriesId=?) ids
    LEFT JOIN MatchTeam m USING(MatchId) LEFT JOIN MatchLeague ml USING(MatchId) LEFT JOIN TrackedLeagueMatches t USING(MatchId)`).all(seriesId,seriesId);
  if(!games.length)fail('The series has no tracked or recorded games.');
  if(games.some(game=>game.RecordedLeagueId!=null&&game.RecordedLeagueId!==leagueId||game.TrackedLeagueId!=null&&game.TrackedLeagueId!==leagueId
    ||game.TeamRad!=null&&!samePair(game.TeamRad,game.TeamDire,match.team1Id,match.team2Id)))
    fail('Every recorded game must belong to this league and matchup.');
  if(series.Stage!=='p'&&games.some(({MatchId})=>stageForLeagueMatch(db,leagueId,MatchId)!=='p'))
    fail('Only playoff games can be attached to the playoff bracket.');
  if(series.Stage==='p'&&lifecycle?.BestOf&&lifecycle.BestOf!==match.bestOf)fail('The recorded series format must match this playoff match.');
  const event=hasTable(db,'ScheduledEvents')?db.prepare(`SELECT * FROM ScheduledEvents WHERE SeriesId=? AND Stage='playoff'
    AND Status NOT IN ('cancelled','replaced','forfeit')`).get(seriesId):null;
  if(event&&event.BestOf!==match.bestOf)fail('Update the scheduled fixture format first so its rules match the bracket.',409);
  return {series,lifecycle,event};
}

export function playoffSeriesCandidates(db,leagueId,{matchId,team1Id,team2Id,bestOf}) {
  const current=readPlayoffBracket(db,leagueId),matches=playoffMatches(current.playoffBracket);
  const original=matches.find(match=>String(match.id)===matchId);
  if(!original)fail('Save the bracket before attaching a recorded series.');
  const match={...original,team1Id:Number(team1Id),team2Id:Number(team2Id),bestOf:Number(bestOf)};
  if(![match.team1Id,match.team2Id].every(id=>Number.isSafeInteger(id)&&id>0)||match.team1Id===match.team2Id)
    fail('Both teams must be known before attaching a series.');
  if(!(match.bracket==='grand'?finalFormats:[3]).includes(match.bestOf))fail('Choose a valid playoff format.');
  const rows=db.prepare(`SELECT * FROM SeriesInfo WHERE LeagueId=? AND ((Team1=? AND Team2=?) OR (Team1=? AND Team2=?))
    ORDER BY SeriesId DESC`).all(leagueId,match.team1Id,match.team2Id,match.team2Id,match.team1Id);
  return rows.flatMap(series=>{
    try{attachmentTarget(db,leagueId,match,series.SeriesId,matches);}catch(error){if(error.status)return [];throw error;}
    const games=db.prepare(`SELECT DISTINCT m.MatchId,m.WinnerId FROM SeriesMatch sm JOIN MatchTeam m USING(MatchId)
      WHERE sm.SeriesId=? AND m.Rehost=0 AND (SELECT COUNT(DISTINCT PlayerId) FROM MatchPlayer p WHERE p.MatchId=m.MatchId)=10
      ${hasTable(db,'OfficialMatchStatus')?"AND NOT EXISTS(SELECT 1 FROM OfficialMatchStatus c WHERE c.MatchId=m.MatchId AND c.Status IN ('abandoned','superseded'))":''}`).all(series.SeriesId);
    const team1Score=games.filter(game=>game.WinnerId===match.team1Id).length,team2Score=games.filter(game=>game.WinnerId===match.team2Id).length;
    const pending=db.prepare("SELECT 1 FROM TrackedLeagueMatches WHERE SeriesId=? AND ResultStatus NOT IN ('imported','remake') LIMIT 1").get(series.SeriesId);
    const status=Math.max(team1Score,team2Score)===(match.bestOf+1)/2&&!pending?'completed':'in_progress';
    return [{seriesId:series.SeriesId,date:series.DateCreated,team1Score,team2Score,status,correctsStage:series.Stage!=='p'}];
  });
}

function attachPlayoffSeries(db,leagueId,match,matches) {
  const {series,event}=attachmentTarget(db,leagueId,match,match.seriesId,matches);
  db.prepare("UPDATE SeriesInfo SET Stage='p' WHERE SeriesId=?").run(series.SeriesId);
  db.prepare(`INSERT INTO SeriesLifecycle(SeriesId,EventId,BestOf,FormatSource,BracketMatchId,UpdatedAt)
    VALUES(?,?,?,'bracket',?,?) ON CONFLICT(SeriesId) DO UPDATE SET EventId=excluded.EventId,
    BestOf=excluded.BestOf,FormatSource=excluded.FormatSource,BracketMatchId=excluded.BracketMatchId,UpdatedAt=excluded.UpdatedAt`)
    .run(series.SeriesId,event?.EventId||null,match.bestOf,String(match.id),new Date().toISOString());
  db.prepare("UPDATE TrackedLeagueMatches SET Stage='p',EventId=? WHERE SeriesId=?").run(event?.EventId||null,series.SeriesId);
  const state=refreshSeriesLifecycle(db,series.SeriesId);
  if(state.Status==='needs_review')fail('The recorded games conflict with this playoff format. Correct the series before attaching it.',409);
  if(match.resultSource==='manual')return;
  match.team1Score=match.team1Id===series.Team1?state.Team1Wins:state.Team2Wins;
  match.team2Score=match.team1Id===series.Team1?state.Team2Wins:state.Team1Wins;
  match.seriesStatus=state.Status;match.resultSource='recorded';
  // In-progress links live in SeriesLifecycle so the normal clinch handler can
  // attach the final result and advance both teams when the remaining games arrive.
  if(state.Status!=='completed')match.seriesId=null;
}
export function savePlayoffBracket(db,leagueId,{bracketData,revision},audit=()=>{}) {
  return db.transaction(()=>{
    const current=readPlayoffBracket(db,leagueId);
    if(revision!==current.revision)fail('The bracket changed while you were editing. Reload to include the latest results.',409);
    if(!bracketData||!Array.isArray(bracketData.upperBracket)||!Array.isArray(bracketData.lowerBracket)||!Array.isArray(bracketData.grandFinals))fail('Provide a valid playoff bracket.');
    const bracket=structuredClone(bracketData),matches=playoffMatches(bracket);
    if(!matches.length||matches.length>256||bracket.grandFinals.length!==1)fail('Provide one grand final and a supported bracket structure.');
    let template=current.playoffBracket;
    if(!template) {
      try {template=generatePlayoffBracket(current.result);} catch(error) {fail(error.message);}
    }
    const submitted=shape(bracket);
    if(submitted!==shape(template)&&(current.playoffBracket||submitted!==shape(reversePlayoffDrops(template))))
      fail('Choose a generated layout before publishing. Published match paths cannot change.');
    const dueDates=validateRoundDueDates(bracket.roundDueDates??current.playoffBracket?.roundDueDates,template);
    if(Object.keys(dueDates).length)bracket.roundDueDates=dueDates;
    else delete bracket.roundDueDates;
    const sources=playoffSources(bracket),ids=new Set(),entrants=new Map(current.result.map(team=>[team.TeamId,team]));
    const old=new Map(playoffMatches(current.playoffBracket).map(match=>[match.id,match]));
    const started=playoffMatches(current.playoffBracket).some(match=>playoffHasResult(match)||current.matchDetails[match.id]?.seriesId);
    const challengePublished=hasTable(db,'PlayoffChallenges')&&db.prepare('SELECT 1 FROM PlayoffChallenges WHERE LeagueId=?').get(leagueId);
    const attachments=[];
    for(const match of matches) {
      match.bestOf=playoffFormat(match);
      if(match.bracket==='grand'?!finalFormats.includes(match.bestOf):match.bestOf!==3)fail('Playoffs use BO3. Choose a supported grand final format.');
      for(const slot of [1,2]) {
        const key=`team${slot}Id`,teamId=identity(match[key]);
        if(teamId!==null&&(!Number.isSafeInteger(teamId)||teamId<=0))fail('Select valid teams.');
        match[key]=teamId;
        if(teamId&&entrants.has(teamId)) {match[`team${slot}Name`]=String(entrants.get(teamId).TeamName);match[`team${slot}Seed`]=entrants.get(teamId).Seed;}
        if(sources.has(`${match.id}:${slot}`))continue;
        if(!teamId||ids.has(teamId)||!entrants.has(teamId)||entrants.get(teamId).Bracket!==match.bracket)fail('Assign each qualified team once in its upper or lower starting pool.');
        ids.add(teamId);
        if(teamId!==Number(old.get(match.id)?.[key])&&(started||challengePublished))
          fail(challengePublished?'Starting teams are fixed once the Bracket Challenge opens.':'Starting teams cannot change after playoff play has begun.',409);
      }
      match.team1Score=Number(match.team1Score||0);match.team2Score=Number(match.team2Score||0);
      if(!playoffResult(match).valid)fail(`Enter a valid BO${match.bestOf} score.`);
      if((match.team1Score||match.team2Score)&&(!match.team1Id||!match.team2Id))fail('Both teams must be known before entering a score.');
      const previous=old.get(match.id),detail=current.matchDetails[match.id];
      if(detail?.eventId&&detail.bestOf!==match.bestOf)fail('Update the scheduled fixture format first so its rules match the bracket.',409);
      match.seriesId=identity(match.seriesId);
      if(match.seriesId!==identity(previous?.seriesId)) {
        if(!match.seriesId||detail?.seriesId&&detail.seriesId!==match.seriesId)fail('This match already has a recorded series. Correct its games in the match editor instead.',409);
        attachments.push(match);
      }
      if(detail?.seriesId&&previous) {
        if(['team1Id','team2Id'].some(key=>Number(match[key]||0)!==Number(previous[key]||0)))
          fail('This match has a recorded series. Correct its games in the match editor instead.',409);
        if(detail.bestOf&&match.bestOf!==detail.bestOf)fail('The format must match the linked fixture or recorded series.',409);
        if(['team1Score','team2Score'].some(key=>Number(match[key])!==Number(previous[key]||0))
          &&['team1Score','team2Score'].some(key=>Number(match[key])!==Number(detail[key]??previous[key]??0)))
          match.resultSource='manual';
      }
      if(match.resultSource==='manual') {
        // An override owns the bracket result without changing the recorded games.
        match.seriesId=match.seriesId||detail?.seriesId||null;
        delete match.seriesStatus;
      }
    }
    if(ids.size!==entrants.size)fail('Every qualified team needs a starting slot.');
    for(const match of matches) {
      const detail=current.matchDetails[match.id];
      if(detail?.seriesId&&!attachments.includes(match)&&match.resultSource!=='manual') {
        match.team1Score=detail.team1Score??match.team1Score;match.team2Score=detail.team2Score??match.team2Score;
        match.seriesStatus=detail.seriesStatus;
      }
    }
    for(const match of attachments)attachPlayoffSeries(db,leagueId,match,matches);
    const resolved=resolvePlayoffProgression(bracket);
    if(resolved.errors.length)fail(resolved.errors[0],409);
    db.prepare(`INSERT INTO PlayoffBracket(LeagueId,PlayoffStructure) VALUES(?,?) ON CONFLICT(LeagueId) DO UPDATE SET PlayoffStructure=excluded.PlayoffStructure`)
      .run(leagueId,JSON.stringify(resolved.bracket));
    for(const match of playoffMatches(resolved.bracket)) {
      const detail=current.matchDetails[match.id];
      if(detail?.seriesId&&!detail.bestOf&&hasTable(db,'SeriesLifecycle')) {
        db.prepare("UPDATE SeriesLifecycle SET BestOf=?,FormatSource='bracket' WHERE SeriesId=? AND BestOf IS NULL").run(match.bestOf,detail.seriesId);
        refreshSeriesLifecycle(db,detail.seriesId);
      }
    }
    if(hasTable(db,'SeriesLifecycle'))advanceCompletedPlayoffSeries(db,leagueId);
    if(hasTable(db,'BettingRefreshState'))markBettingDirty(db,new Date(),{refreshAnalytics:true});
    if(hasTable(db,'MatchResultsState'))resultsChanged(db);
    audit('Playoff Bracket',`Saved playoff seeding, results and formats for league ${leagueId}`);
    return {success:true,...readPlayoffBracket(db,leagueId)};
  }).immediate();
}
