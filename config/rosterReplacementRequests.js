import {currentSeasonRoster} from '../betting/rosterMembership.js';
import {fail} from '../betting/scheduleStore.js';
import {readRosterOrder,validRosterOrder} from './rosterDisplayOrder.js';

const positive=value=>/^\d+$/.test(String(value))&&Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):null;
const playerLabel=(id,name)=>String(name||`Player ${id}`);

export function initializeRosterReplacementRequests(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS RosterReplacementRequests (
    RequestId INTEGER PRIMARY KEY AUTOINCREMENT,
    SeasonId INTEGER NOT NULL, TeamKey INTEGER NOT NULL, TeamName TEXT NOT NULL,
    CaptainId INTEGER NOT NULL, Slot INTEGER NOT NULL,
    OutgoingId INTEGER NOT NULL, OutgoingName TEXT NOT NULL, OutgoingMMR INTEGER,
    IncomingId INTEGER NOT NULL, IncomingName TEXT NOT NULL, IncomingMMR INTEGER,
    Note TEXT NOT NULL, CreatedAtUtc TEXT NOT NULL,
    Status TEXT NOT NULL DEFAULT 'pending' CHECK(Status IN ('pending','approved','denied')),
    DecidedAtUtc TEXT, DecidedBy INTEGER, ChangeId INTEGER,
    DiscordMessageId TEXT, DiscordRetryAtUtc TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_RosterReplacementRequests_PendingSlot
    ON RosterReplacementRequests(SeasonId,TeamKey,Slot) WHERE Status='pending';`);
}

export function createRosterReplacementRequests({db,schedules}) {
  initializeRosterReplacementRequests(db);
  const activeSeason=db.prepare(`SELECT SeasonId,LeagueName,ExternalLeagueId FROM LeagueSeasons WHERE Status='active'
    ORDER BY SeasonId DESC LIMIT 1`);
  const captainTeams=db.prepare(`SELECT t.TeamSubmissionId,CAST(t.TeamName AS TEXT) AS TeamName,t.CaptainId FROM SeasonTeams t
    WHERE t.SeasonId=@seasonId AND (t.CaptainId=@actor OR EXISTS (
      SELECT 1 FROM TeamCoCaptains c WHERE c.TeamSubmissionId=t.TeamSubmissionId AND c.PlayerId=@actor
    )) ORDER BY t.TeamName,t.TeamSubmissionId`);
  const playerName=db.prepare('SELECT CAST(PlayerName AS TEXT) AS name FROM PlayerInfo WHERE PlayerId=?');
  const recordedMmr=db.prepare(`SELECT COALESCE(
    (SELECT ConfirmedMMR FROM SeasonPendingRosterSlots WHERE TeamSubmissionId=@team AND ConfirmedPlayerId=@player),
    (SELECT MMR FROM SeasonTeamPlayers WHERE TeamSubmissionId=@team AND PlayerId=@player)
  ) AS mmr`);
  const currentTeam=(teamKey,seasonId)=>db.prepare('SELECT 1 FROM SeasonTeams WHERE TeamSubmissionId=? AND SeasonId=?').get(teamKey,seasonId);
  const rosterFor=seasonId=>currentSeasonRoster(db,seasonId,'active');
  const managedTeams=(seasonId,actor,roster)=>captainTeams.all({seasonId,actor})
    .filter(team=>roster.some(member=>member.TeamSubmissionId===team.TeamSubmissionId&&member.PlayerId===Number(actor)));

  function requireCaptain(actor,seasonId,teamKey) {
    if(!seasonId||!teamKey)fail('Select your team in the active season.');
    const season=activeSeason.get();
    if(season?.SeasonId!==seasonId)fail('The active season changed. Refresh and try again.',409);
    const roster=rosterFor(seasonId);
    const team=managedTeams(seasonId,actor,roster).find(item=>item.TeamSubmissionId===teamKey);
    if(!team)fail('Only a current captain can manage this team.',403);
    return {season,team,roster};
  }

  function overview(actor) {
    const season=activeSeason.get();
    if(!season||!captainTeams.get({seasonId:season.SeasonId,actor}))return {teams:[]};
    const roster=rosterFor(season.SeasonId);
    const rosterSlots=schedules.rosterSlots(season.SeasonId);
    const history=db.prepare(`SELECT RequestId,OutgoingId,OutgoingName,IncomingId,IncomingName,Note,Status,CreatedAtUtc,DecidedAtUtc,Slot
      FROM RosterReplacementRequests WHERE SeasonId=? AND TeamKey=? ORDER BY RequestId DESC`);
    const coCaptains=db.prepare('SELECT PlayerId FROM TeamCoCaptains WHERE TeamSubmissionId=? ORDER BY AddedAtUtc,PlayerId').pluck();
    const teams=managedTeams(season.SeasonId,actor,roster).map(team=>{
      const key=team.TeamSubmissionId,order=readRosterOrder(db,key);
      const slots=rosterSlots.filter(slot=>slot.teamKey===key).map(({slot,playerId,pending,name})=>({slot,playerId,pending,name}));
      const activePlayers=slots.filter(slot=>slot.playerId&&!slot.pending);
      return {key,name:team.TeamName,order,slots,captainId:team.CaptainId,
        coCaptainIds:coCaptains.all(key).filter(id=>id!==team.CaptainId&&activePlayers.some(slot=>slot.playerId===id)),players:activePlayers
        .map(slot=>({id:slot.playerId,name:playerLabel(slot.playerId,slot.name),slot:slot.slot,
          position:order.indexOf(slot.slot)+1})).sort((a,b)=>a.position-b.position),requests:history.all(season.SeasonId,key)};
    });
    return {season:{id:season.SeasonId,name:season.LeagueName},teams,managerId:Number(actor)};
  }

  function setCoCaptain(actor,body,now=new Date()) {
    const seasonId=positive(body.seasonId),teamKey=positive(body.teamKey),playerId=positive(body.playerId);
    if(!playerId||typeof body.enabled!=='boolean')fail('Choose a player and a co-captain action.');
    return db.transaction(()=>{
      const {team,roster}=requireCaptain(actor,seasonId,teamKey);
      if(playerId===Number(actor)||playerId===team.CaptainId)fail('Choose another teammate to change their co-captain access.');
      if(!roster.some(member=>member.TeamSubmissionId===teamKey&&member.PlayerId===playerId))fail('Choose a confirmed player on this team.');
      const changed=body.enabled
        ? db.prepare('INSERT INTO TeamCoCaptains VALUES(?,?,?) ON CONFLICT(TeamSubmissionId,PlayerId) DO NOTHING').run(teamKey,playerId,now.toISOString())
        : db.prepare('DELETE FROM TeamCoCaptains WHERE TeamSubmissionId=? AND PlayerId=?').run(teamKey,playerId);
      if(changed.changes) {
        schedules.audit('Team Co-Captain Changed',`${body.enabled?'Appointed':'Removed'} co-captain ${playerId} for team ${teamKey} in season ${seasonId} by ${actor}`);
      }
    }).immediate();
  }

  function reorder(actor,body) {
    const seasonId=positive(body.seasonId),teamKey=positive(body.teamKey);
    return db.transaction(()=>{
      requireCaptain(actor,seasonId,teamKey);
      if(!validRosterOrder(body.expectedOrder))fail('Refresh the current positions before saving.',409);
      return schedules.reorderRoster(seasonId,{...body,teamKey},actor);
    }).immediate();
  }

  function submit(actor,body,now=new Date()) {
    const teamKey=positive(body.teamKey),seasonId=positive(body.seasonId),outgoing=positive(body.outgoingId),incoming=positive(body.incomingId);
    const name=typeof body.incomingName==='string'?body.incomingName.trim():'';
    const note=typeof body.note==='string'?body.note.trim():'';
    const mmr=body.incomingMmr==null||body.incomingMmr===''?null:positive(body.incomingMmr);
    if(!seasonId||!teamKey||!outgoing||!incoming||incoming===outgoing)fail('Choose a roster player and a different replacement account.');
    if(name.length>40||note.length>300)fail('Use at most 40 characters for the name and 300 for the note.');
    if(mmr==null&&body.incomingMmr!=null&&body.incomingMmr!=='')fail('Enter a positive whole number for MMR.');

    return db.transaction(()=>{
      const {team,roster}=requireCaptain(actor,seasonId,teamKey);
      const player=roster.find(member=>member.TeamSubmissionId===teamKey&&member.PlayerId===outgoing);
      if(!player)fail('The outgoing player is no longer on this roster. Refresh and try again.',409);
      if(roster.some(member=>member.PlayerId===incoming))fail('The replacement player is already on a roster.',409);
      if(db.prepare(`SELECT 1 FROM RosterReplacementRequests
        WHERE SeasonId=? AND TeamKey=? AND Slot=? AND Status='pending'`).get(seasonId,teamKey,player.Slot))
        fail('This roster position already has a pending request.',409);
      const result=db.prepare(`INSERT INTO RosterReplacementRequests
        (SeasonId,TeamKey,TeamName,CaptainId,Slot,OutgoingId,OutgoingName,OutgoingMMR,IncomingId,IncomingName,IncomingMMR,Note,CreatedAtUtc)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(seasonId,teamKey,team.TeamName,actor,player.Slot,outgoing,
        playerLabel(outgoing,playerName.get(outgoing)?.name),recordedMmr.get({team:teamKey,player:outgoing}).mmr,
        incoming,playerLabel(incoming,playerName.get(incoming)?.name||name),mmr,note,now.toISOString());
      return Number(result.lastInsertRowid);
    }).immediate();
  }

  const pending=()=>db.prepare(`SELECT r.*,s.LeagueName,CAST(p.PlayerName AS TEXT) AS CaptainName
    FROM RosterReplacementRequests r JOIN LeagueSeasons s ON s.SeasonId=r.SeasonId
    LEFT JOIN PlayerInfo p ON p.PlayerId=r.CaptainId WHERE r.Status='pending' ORDER BY r.RequestId`).all();

  function decide(requestId,decision,actor,now=new Date()) {
    if(!['approved','denied'].includes(decision))fail('Choose Approve or Deny.');
    const request=db.transaction(()=>{
      const row=db.prepare('SELECT * FROM RosterReplacementRequests WHERE RequestId=?').get(requestId);
      if(!row)fail('Request not found.',404);
      if(row.Status!=='pending')fail('This request has already been reviewed.',409);
      let changeId=null;
      if(decision==='approved') {
        if(activeSeason.get()?.SeasonId!==row.SeasonId||!currentTeam(row.TeamKey,row.SeasonId))
          fail('The team is no longer in the active season. You can deny this request.',409);
        if(!rosterFor(row.SeasonId).some(member=>member.TeamSubmissionId===row.TeamKey&&member.Slot===row.Slot&&member.PlayerId===row.OutgoingId))
          fail('The roster position has changed. You can deny this request.',409);
        ({changeId}=schedules.changeRoster(row.SeasonId,{playerId:row.OutgoingId,fromTeamKey:row.TeamKey,
          replacementPlayerId:row.IncomingId,replacementPlayerName:row.IncomingName.slice(0,40),effectiveAtUtc:now.toISOString(),
          reason:`Approved replacement request #${row.RequestId}.`},actor,now,{deferChanged:true}));
      }
      db.prepare(`UPDATE RosterReplacementRequests SET Status=?,DecidedAtUtc=?,DecidedBy=?,ChangeId=? WHERE RequestId=?`)
        .run(decision,now.toISOString(),actor,changeId,requestId);
      schedules.audit('Roster Replacement Request Reviewed',`${decision==='approved'?'Approved':'Denied'} request #${requestId} for team ${row.TeamKey} in season ${row.SeasonId}`);
      return {seasonId:row.SeasonId,changeId};
    }).immediate();
    if(request.changeId)schedules.changed(request.seasonId);
    return {requestId,status:decision,changeId:request.changeId};
  }

  return {overview,requireCaptain,setCoCaptain,reorder,submit,pending,decide};
}
