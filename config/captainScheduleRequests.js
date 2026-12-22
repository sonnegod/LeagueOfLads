import {LEAGUE_TIMEZONE,localToUtc} from '../betting/scheduleParser.js';
import {fail} from '../betting/scheduleStore.js';
import {currentLeagueStage,stageName} from './seriesLifecycle.js';
import {scheduleDefaults} from './scheduleFormats.js';
import {allowedFormats,fixtureDefault,fixtureFormats} from '../shared/fixtureFormats.js';

function kickoff(value,now) {
  const match=typeof value==='string'&&value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if(!match)fail('Enter a kickoff date and time in New York time.');
  const [year,month,day,hour,minute]=match.slice(1).map(Number);
  const result=localToUtc({year,month,day,hour,minute});
  if(result.error==='ambiguous_dst_time')fail('That New York time occurs twice. Please choose a different kickoff.');
  if(result.error)fail('That kickoff is invalid in New York time.');
  if(Date.parse(result.utc)<=now.getTime())fail('Choose a kickoff in the future.');
  return result.utc;
}

export function createCaptainScheduleRequests({db,schedules}) {
  db.exec(`CREATE TABLE IF NOT EXISTS CaptainScheduleRequests (
    RequestId INTEGER PRIMARY KEY AUTOINCREMENT,
    SeasonId INTEGER NOT NULL, TeamKey INTEGER NOT NULL, OpponentKey INTEGER NOT NULL CHECK(TeamKey<>OpponentKey),
    CaptainId INTEGER NOT NULL, Stage TEXT NOT NULL, BestOf INTEGER NOT NULL, KickoffUtc TEXT NOT NULL,
    PreviousEventId INTEGER, PreviousRevision INTEGER, PreviousKickoffUtc TEXT,
    CreatedAtUtc TEXT NOT NULL, Status TEXT NOT NULL DEFAULT 'pending' CHECK(Status IN ('pending','approved','denied')),
    EventId INTEGER, DecidedBy INTEGER, DecidedAtUtc TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_CaptainScheduleRequests_PendingPair
    ON CaptainScheduleRequests(SeasonId,Stage,MIN(TeamKey,OpponentKey),MAX(TeamKey,OpponentKey)) WHERE Status='pending';`);

  const requestRows=`SELECT r.*,a.TeamName,b.TeamName AS OpponentName,CAST(p.PlayerName AS TEXT) AS CaptainName
    FROM CaptainScheduleRequests r LEFT JOIN SeasonTeams a ON a.TeamSubmissionId=r.TeamKey
    LEFT JOIN SeasonTeams b ON b.TeamSubmissionId=r.OpponentKey LEFT JOIN PlayerInfo p ON p.PlayerId=r.CaptainId`;
  const pairFixtures=db.prepare(`SELECT * FROM ScheduledEvents WHERE SeasonId=@seasonId AND Stage=@stage
    AND MIN(Team1Key,Team2Key)=MIN(@teamKey,@opponentKey) AND MAX(Team1Key,Team2Key)=MAX(@teamKey,@opponentKey)
    AND Status IN ('scheduled','needs_review') AND StartedAtUtc IS NULL AND ScheduledStartUtc>@now
    AND (SourceMessageId IS NULL OR SourceMessageId NOT LIKE 'local-test:%') ORDER BY ScheduledStartUtc,EventId`);
  const pendingPair=db.prepare(`SELECT 1 FROM CaptainScheduleRequests WHERE SeasonId=@seasonId AND Stage=@stage AND Status='pending'
    AND MIN(TeamKey,OpponentKey)=MIN(@teamKey,@opponentKey) AND MAX(TeamKey,OpponentKey)=MAX(@teamKey,@opponentKey)`);

  function read(season,teamKey,now=new Date()) {
    const seasonId=season.SeasonId;
    const defaults=scheduleDefaults(db,season),stage=defaults.stage;
    const opponents=db.prepare(`SELECT TeamSubmissionId AS key,TeamName AS name FROM SeasonTeams WHERE SeasonId=? AND TeamSubmissionId<>?
      ORDER BY TeamName COLLATE NOCASE,TeamSubmissionId`).all(seasonId,teamKey);
    const upcoming=db.prepare(`SELECT e.EventId,e.Revision,e.ScheduledStartUtc,e.Stage,e.BestOf,
      opponent.TeamSubmissionId AS OpponentKey,opponent.TeamName AS OpponentName FROM ScheduledEvents e
      JOIN SeasonTeams opponent ON opponent.TeamSubmissionId=CASE WHEN e.Team1Key=@teamKey THEN e.Team2Key ELSE e.Team1Key END
        AND opponent.SeasonId=e.SeasonId
      WHERE e.SeasonId=@seasonId AND @teamKey IN (e.Team1Key,e.Team2Key) AND e.Status='scheduled'
      AND e.StartedAtUtc IS NULL AND e.ScheduledStartUtc>@now
      AND (e.SourceMessageId IS NULL OR e.SourceMessageId NOT LIKE 'local-test:%') ORDER BY e.ScheduledStartUtc,e.EventId`)
      .all({seasonId,teamKey,now:now.toISOString()});
    const requests=db.prepare(`${requestRows} WHERE r.SeasonId=? AND ? IN (r.TeamKey,r.OpponentKey)
      ORDER BY r.Status='pending' DESC,r.RequestId DESC LIMIT 50`).all(seasonId,teamKey)
      .map(({RequestId,Status,TeamKey,TeamName,OpponentKey,OpponentName,Stage,BestOf,KickoffUtc,PreviousKickoffUtc})=>
        ({RequestId,Status,Stage,BestOf,KickoffUtc,PreviousKickoffUtc,OpponentKey:TeamKey===teamKey?OpponentKey:TeamKey,
          OpponentName:TeamKey===teamKey?OpponentName:TeamName}));
    return {stage,formats:fixtureFormats[stage],opponents:opponents.map(row=>({...row,
      bestOf:fixtureDefault(defaults,stage,teamKey,row.key),formats:allowedFormats(defaults,stage,teamKey,row.key)})),upcoming,requests};
  }

  function findReschedule(seasonId,teamKey,opponentKey,eventId,revision,now) {
    const event=schedules.get(eventId);
    if(!event||event.SeasonId!==seasonId||![event.Team1Key,event.Team2Key].includes(teamKey)
      ||![event.Team1Key,event.Team2Key].includes(opponentKey))fail('Select an upcoming fixture for these teams.',404);
    if(event.Revision!==revision||event.Status!=='scheduled'||event.StartedAtUtc||Date.parse(event.ScheduledStartUtc)<=now.getTime()
      ||event.SourceMessageId?.startsWith('local-test:'))fail('The fixture changed or is no longer upcoming. Refresh and try again.',409);
    return event;
  }

  // The captain check and submission run in the same route transaction.
  function submit(season,teamKey,body,actor,now=new Date()) {
    const seasonId=season.SeasonId,opponentKey=Number(body.opponentKey);
    if(!Number.isSafeInteger(opponentKey)||opponentKey===teamKey||!db.prepare('SELECT 1 FROM SeasonTeams WHERE SeasonId=? AND TeamSubmissionId=?').get(seasonId,opponentKey))
      fail('Choose another team in the active season.');
    const event=body.eventId==null?null:findReschedule(seasonId,teamKey,opponentKey,Number(body.eventId),Number(body.revision),now);
    const defaults=event?null:scheduleDefaults(db,season);
    const stage=event?.Stage||defaults.stage;
    if(!event&&body.stage!==stage)fail('The league stage changed. Refresh and try again.',409);
    const bestOf=event?.BestOf??Number(body.bestOf??fixtureDefault(defaults,stage,teamKey,opponentKey));
    if(!allowedFormats(defaults,stage,teamKey,opponentKey).includes(bestOf))fail('Choose a series format for this stage.');
    const start=kickoff(body.localTime,now);
    if(event?.ScheduledStartUtc===start)fail('Choose a different kickoff for this fixture.');

    const pair={seasonId,stage,teamKey,opponentKey};
    if(pendingPair.get(pair))fail('These teams already have a pending request for this stage.',409);
    if(!event&&pairFixtures.get({...pair,now:now.toISOString()}))fail('These teams already have an upcoming fixture. Request a new time from that fixture.',409);

    const result=db.prepare(`INSERT INTO CaptainScheduleRequests (SeasonId,TeamKey,OpponentKey,CaptainId,Stage,BestOf,KickoffUtc,
      PreviousEventId,PreviousRevision,PreviousKickoffUtc,CreatedAtUtc) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(seasonId,teamKey,opponentKey,actor,stage,bestOf,start,event?.EventId??null,event?.Revision??null,event?.ScheduledStartUtc??null,now.toISOString());
    return Number(result.lastInsertRowid);
  }

  const pending=seasonId=>db.prepare(`${requestRows} WHERE r.SeasonId=? AND r.Status='pending' ORDER BY r.RequestId`).all(seasonId);

  function decide(seasonId,requestId,decision,actor,now=new Date()) {
    if(!['approved','denied'].includes(decision))fail('Choose Approve or Deny.');
    const {eventId,changed}=db.transaction(()=>{
      const row=db.prepare('SELECT * FROM CaptainScheduleRequests WHERE SeasonId=? AND RequestId=?').get(seasonId,requestId);
      if(!row)fail('Schedule request not found.',404);
      if(row.Status!=='pending')fail('This schedule request has already been reviewed.',409);
      let eventId=null,changed=false;
      if(decision==='approved') {
        const season=db.prepare("SELECT ExternalLeagueId FROM LeagueSeasons WHERE SeasonId=? AND Status='active'").get(seasonId);
        if(!season)fail('This season is no longer active.',409);
        if(Date.parse(row.KickoffUtc)<=now.getTime())fail('This kickoff has passed. Deny the request and ask for a new time.',409);
        const previous=row.PreviousEventId?findReschedule(seasonId,row.TeamKey,row.OpponentKey,row.PreviousEventId,row.PreviousRevision,now):null;
        if(!previous&&stageName(currentLeagueStage(db,season.ExternalLeagueId))!==row.Stage)fail('The league stage changed after submission.',409);
        if(db.prepare('SELECT COUNT(*) FROM SeasonTeams WHERE SeasonId=? AND TeamSubmissionId IN (?,?)')
          .pluck().get(seasonId,row.TeamKey,row.OpponentKey)!==2)fail('Both teams must still belong to the season.',409);
        const other=pairFixtures.all({seasonId,teamKey:row.TeamKey,opponentKey:row.OpponentKey,stage:row.Stage,now:now.toISOString()})
          .filter(fixture=>fixture.EventId!==previous?.EventId);
        const existing=other.length===1&&other[0].Status==='scheduled'&&other[0].ScheduledStartUtc===row.KickoffUtc&&other[0].BestOf===row.BestOf?other[0]:null;
        if(other.length&&(previous||!existing))fail('A different upcoming fixture already exists for these teams. Review it before approving.',409);
        if(existing)eventId=existing.EventId;
        else {
          const event=schedules.save(seasonId,{eventId:previous?.EventId,revision:previous?.Revision,
            team1Key:previous?.Team1Key??row.TeamKey,team2Key:previous?.Team2Key??row.OpponentKey,stage:row.Stage,bestOf:row.BestOf,
            scheduledStartUtc:row.KickoffUtc,timezone:LEAGUE_TIMEZONE,sourceMessageId:`captain-schedule:${requestId}`},actor,now,{deferChanged:true});
          eventId=event.EventId;changed=true;
        }
      }
      db.prepare('UPDATE CaptainScheduleRequests SET Status=?,EventId=?,DecidedBy=?,DecidedAtUtc=? WHERE RequestId=?')
        .run(decision,eventId,actor,now.toISOString(),requestId);
      schedules.audit('Captain Schedule Request Reviewed',`${decision==='approved'?'Approved':'Denied'} schedule request #${requestId} in season ${seasonId}`);
      return {eventId,changed};
    }).immediate();
    if(changed)schedules.changed(seasonId);
    return {status:decision,eventId};
  }

  return {read,submit,pending,decide};
}
