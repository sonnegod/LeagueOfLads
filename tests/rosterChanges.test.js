import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {preseasonFixture} from './helpers/bettingFixture.js';
import {ScheduleStore} from '../betting/scheduleStore.js';
import {createAdminRosterRouter,createTeamManagerRouter} from '../routes/rosterRoutes.js';
import {mutationRefresh} from '../betting/runtime.js';
import TeamRosterStore from '../config/teamRosterStore.js';
import {createRosterReplacementRequests} from '../config/rosterReplacementRequests.js';
import {createRosterRequestNotifier} from '../discordbot/rosterRequestNotifications.js';
import {createCaptainScheduleRequests} from '../config/captainScheduleRequests.js';
import {createAdminMatchRouter} from '../routes/adminMatchRoutes.js';

const now=new Date('2026-10-15T12:00:00Z'),effectiveAtUtc='2026-10-14T12:00:00.000Z';
function fixture() {
  const f=preseasonFixture([4]),audit=[];let refreshes=0;
  f.league.pragma('foreign_keys=ON');
  f.league.exec(`CREATE TABLE PlayerInfo(PlayerId INTEGER PRIMARY KEY,PlayerName STRING (40) NOT NULL,LastDateChanged TEXT);
    INSERT INTO PlayerInfo(PlayerId,PlayerName) SELECT DISTINCT PlayerId,'Player '||PlayerId FROM SeasonTeamPlayers;
    ALTER TABLE SeasonTeams ADD COLUMN CaptainId INTEGER;
    ALTER TABLE SeasonTeams ADD COLUMN UpdatedAt TEXT;
    ALTER TABLE LeagueSeasons ADD COLUMN EndedAt TEXT;
    UPDATE SeasonTeams SET CaptainId=(SELECT MIN(PlayerId) FROM SeasonTeamPlayers p WHERE p.TeamSubmissionId=SeasonTeams.TeamSubmissionId);
    UPDATE LeagueSeasons SET Status='active' WHERE SeasonId=2;
    CREATE TABLE TeamRosterPlayers(TeamSubmissionId INTEGER REFERENCES SeasonTeams(TeamSubmissionId),PlayerId INTEGER REFERENCES PlayerInfo(PlayerId),
      Slot INTEGER,FinalizedAt TEXT,PRIMARY KEY(TeamSubmissionId,PlayerId),UNIQUE(TeamSubmissionId,Slot));
    INSERT INTO TeamRosterPlayers SELECT TeamSubmissionId,PlayerId,Slot,'2026-10-13T01:00:00.000Z' FROM SeasonTeamPlayers;
    CREATE TABLE TeamRosterPeriods(TeamSubmissionId INTEGER PRIMARY KEY,EffectiveFrom TEXT,EffectiveTo TEXT,FromEstimated INTEGER);
    INSERT INTO TeamRosterPeriods SELECT TeamSubmissionId,'2026-10-13T01:00:00.000Z',NULL,0 FROM SeasonTeams;
    CREATE TABLE MatchLeague(MatchId INTEGER,LeagueId INTEGER,DatePlayed TEXT);
    CREATE TABLE LeagueRosterEntries(EntryId INTEGER PRIMARY KEY,LeagueId INTEGER,TeamSubmissionId INTEGER,TeamId INTEGER,GroupId INTEGER,DisplayName TEXT);
    INSERT INTO LeagueRosterEntries SELECT TeamSubmissionId,CASE WHEN SeasonId=2 THEN 200 ELSE 100 END,TeamSubmissionId,ExternalTeamId,GroupId,TeamName FROM SeasonTeams;`);
  const schedules=new ScheduleStore(f.league,{audit:(...entry)=>audit.push(entry),changed:()=>refreshes++});
  return {...f,schedules,audit,refreshes:()=>refreshes};
}
const replace=(f,body={})=>f.schedules.changeRoster(2,{playerId:210,fromTeamKey:21,replacementPlayerId:999,
  replacementPlayerName:'Newcomer',effectiveAtUtc,reason:'Permanent replacement',...body},'99',now);

test('roster status returns numeric-only legacy player names as text without changing stored data',()=>{
  const f=fixture();try {
    f.league.prepare('UPDATE PlayerInfo SET PlayerName=? WHERE PlayerId=?').run('12345',210);
    f.league.prepare('UPDATE PlayerInfo SET PlayerName=? WHERE PlayerId=?').run('0',211);
    assert.equal(typeof f.league.prepare('SELECT PlayerName FROM PlayerInfo WHERE PlayerId=210').get().PlayerName,'number');
    const slots=f.schedules.rosterSlots(2);
    assert.equal(slots.find(p=>p.playerId===210).name,'12345');
    assert.equal(slots.find(p=>p.playerId===211).name,'0');
    assert.equal(f.league.prepare('SELECT PlayerName FROM PlayerInfo WHERE PlayerId=210').get().PlayerName,12345);
  }finally{f.close();}
});

test('a replacement can be a new account, preserves past membership and original signup, and appears on the public roster',()=>{
  const f=fixture();try {
    replace(f);
    assert.equal(f.league.prepare('SELECT PlayerName FROM PlayerInfo WHERE PlayerId=999').get().PlayerName,'Newcomer');
    assert.equal(f.league.prepare('SELECT PlayerId FROM TeamRosterPlayers WHERE TeamSubmissionId=21 AND Slot=0').get().PlayerId,999);
    assert.equal(f.league.prepare('SELECT PlayerId FROM SeasonTeamPlayers WHERE TeamSubmissionId=21 AND Slot=0').get().PlayerId,210);
    assert.equal(f.league.prepare('SELECT EffectiveToUtc FROM TeamRosterMembershipHistory WHERE TeamSubmissionId=21 AND PlayerId=210').get().EffectiveToUtc,effectiveAtUtc);
    assert.equal(f.league.prepare('SELECT EffectiveFromUtc FROM TeamRosterMembershipHistory WHERE TeamSubmissionId=21 AND PlayerId=999').get().EffectiveFromUtc,effectiveAtUtc);
    assert.equal(f.league.prepare('SELECT COUNT(*) n FROM TeamRosterPlayers WHERE TeamSubmissionId=21').get().n,5);
    assert.equal(new TeamRosterStore(f.league).forSubmission(21).players.find(p=>p.PlayerId===999).PlayerName,'Newcomer');
    assert.equal(f.refreshes(),1);assert.equal(f.audit.at(-1)[0],'Roster Changed');
  }finally{f.close();}
});

test('new roster accounts work without a name, new additions work, and existing names are preserved',()=>{
  const f=fixture();try {
    replace(f,{replacementPlayerName:''});
    assert.equal(f.league.prepare('SELECT PlayerName FROM PlayerInfo WHERE PlayerId=999').get().PlayerName,'Player 999');
    f.schedules.changeRoster(2,{playerId:220,fromTeamKey:22,effectiveAtUtc,reason:'Vacancy'},'99',now);
    f.schedules.changeRoster(2,{playerId:888,toTeamKey:22,slot:0,playerName:'Brand new',effectiveAtUtc,reason:'New player'},'99',now);
    assert.equal(f.league.prepare('SELECT PlayerName FROM PlayerInfo WHERE PlayerId=888').get().PlayerName,'Brand new');
    f.league.exec("INSERT INTO PlayerInfo(PlayerId,PlayerName) VALUES(777,'Existing name')");
    replace(f,{playerId:999,replacementPlayerId:777,replacementPlayerName:'Do not rename',effectiveAtUtc:'2026-10-15T01:00:00.000Z'});
    assert.equal(f.league.prepare('SELECT PlayerName FROM PlayerInfo WHERE PlayerId=777').get().PlayerName,'Existing name');
  }finally{f.close();}
});

test('failed replacements roll back player creation and roster changes and still reject occupied players and slots',()=>{
  const f=fixture();try {
    const before=f.league.prepare('SELECT * FROM TeamRosterPlayers ORDER BY TeamSubmissionId,Slot').all();
    for(const body of [{replacementPlayerId:220},{replacementPlayerId:'bad'},{replacementPlayerId:210},
      {replacementPlayerName:'x'.repeat(41)},{toTeamKey:22,slot:0}]) {
      assert.throws(()=>replace(f,body));
      assert.deepEqual(f.league.prepare('SELECT * FROM TeamRosterPlayers ORDER BY TeamSubmissionId,Slot').all(),before);
      assert.equal(f.league.prepare('SELECT 1 FROM PlayerInfo WHERE PlayerId=999').get(),undefined);
    }
    f.schedules.audit=()=>{throw Error('Audit failure');};
    assert.throws(()=>replace(f),/Audit failure/);
    assert.equal(f.league.prepare('SELECT 1 FROM PlayerInfo WHERE PlayerId=999').get(),undefined);
    assert.equal(f.league.prepare('SELECT COUNT(*) n FROM SeasonRosterChanges').get().n,0);
    assert.deepEqual(f.league.prepare('SELECT * FROM TeamRosterPlayers ORDER BY TeamSubmissionId,Slot').all(),before);
  }finally{f.close();}
});

test('changing the captain updates public metadata without changing players, betting setup, history or pricing',()=>{
  const f=fixture();try {
    const before={setup:f.schedules.setup(2),roster:f.league.prepare('SELECT * FROM TeamRosterPlayers').all(),
      history:f.league.prepare('SELECT * FROM TeamRosterMembershipHistory').all()};
    const saved=f.schedules.changeCaptain(2,{teamKey:21,captainId:211,expectedCaptainId:210},'99',now);
    assert.equal(saved.captainId,211);
    assert.equal(new TeamRosterStore(f.league).forSubmission(21).CaptainId,211);
    assert.equal(new TeamRosterStore(f.league).forSubmission(21).CaptainName,'Player 211');
    assert.deepEqual(f.schedules.setup(2),before.setup);
    assert.deepEqual(f.league.prepare('SELECT * FROM TeamRosterPlayers').all(),before.roster);
    assert.deepEqual(f.league.prepare('SELECT * FROM TeamRosterMembershipHistory').all(),before.history);
    assert.equal(f.league.prepare('SELECT COUNT(*) n FROM SeasonRosterChanges').get().n,0);
    assert.equal(f.refreshes(),0);assert.equal(f.audit.at(-1)[0],'Team Captain Changed');
    assert.equal(f.schedules.teamCaptains(2).find(t=>t.teamKey===21).captainId,211);
    const count=f.audit.length;
    f.schedules.changeCaptain(2,{teamKey:21,captainId:211,expectedCaptainId:211},'99',now);
    assert.equal(f.audit.length,count);
  }finally{f.close();}
});

test('captains must be confirmed current teammates and stale or ended-season edits cannot overwrite the saved captain',()=>{
  const f=fixture();try {
    const change=body=>f.schedules.changeCaptain(2,{teamKey:21,captainId:211,expectedCaptainId:210,...body},'99',now);
    for(const body of [{captainId:220},{teamKey:11},{captainId:999},{expectedCaptainId:undefined}])assert.throws(()=>change(body));
    f.league.prepare('INSERT INTO SeasonPendingRosterSlots(TeamSubmissionId,Slot,EstimatedMMR,CreatedAtUtc,UpdatedAtUtc) VALUES(21,1,6000,?,?)')
      .run(now.toISOString(),now.toISOString());
    assert.throws(()=>change({}),/confirmed/);
    f.league.exec('DELETE FROM SeasonPendingRosterSlots');
    change({});assert.throws(()=>change({captainId:212}),/captain changed/i);
    f.league.exec("UPDATE LeagueSeasons SET Status='ended' WHERE SeasonId=2");
    assert.throws(()=>change({captainId:212,expectedCaptainId:211}),/current season/);
    assert.equal(f.league.prepare('SELECT CaptainId FROM SeasonTeams WHERE TeamSubmissionId=21').get().CaptainId,211);
  }finally{f.close();}
});

test('roster API exposes current captains, accepts a new replacement, and saves captain metadata without queuing pricing',async()=>{
  const f=fixture();let server;
  try {
    const app=express();app.use(express.json());app.use((req,res,next)=>{req.user={id:'76561197960265827'};req.isAuthenticated=()=>true;next();});
    app.use('/rosters',createAdminRosterRouter({league:f.league,schedules:f.schedules}));
    server=app.listen(0,'127.0.0.1');await new Promise(done=>server.once('listening',done));
    const base=`http://127.0.0.1:${server.address().port}/rosters`;
    const status=await(await fetch(base+'/status?seasonId=2')).json();
    assert.equal(status.captains.find(t=>t.teamKey===21).captainId,210);
    const response=await fetch(base+'/seasons/2/roster-changes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      playerId:210,fromTeamKey:21,replacementPlayerId:999,replacementPlayerName:'New player',effectiveAtUtc,reason:'Replacement'})});
    assert.equal(response.status,200);
    const put=body=>fetch(base+'/seasons/2/captain',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await put({teamKey:21,captainId:999,expectedCaptainId:210})).status,200);
    assert.equal((await put({teamKey:21,captainId:211,expectedCaptainId:210})).status,409);
    const updated=await(await fetch(base+'/status?seasonId=2')).json();
    assert.equal(updated.captains.find(t=>t.teamKey===21).captainName,'New player');
    let continued=false;
    mutationRefresh({method:'PUT',path:'/rosters/seasons/2/captain'},{once:()=>{throw Error('Captain metadata must not trigger pricing');}},()=>{continued=true;});
    assert.equal(continued,true);
  }finally{if(server)await new Promise(done=>server.close(done));f.close();}
});

test('inline roster replacement uses server time and preserves the outgoing player slot for a new account',async()=>{
  const f=fixture();let server;
  try {
    const app=express();app.use(express.json());
    app.use((req,res,next)=>{req.user={id:'76561197960265827'};req.isAuthenticated=()=>true;next();});
    app.use('/rosters',createAdminRosterRouter({league:f.league,schedules:f.schedules}));
    server=app.listen(0,'127.0.0.1');await new Promise(done=>server.once('listening',done));
    const before=Date.now();
    const response=await fetch(`http://127.0.0.1:${server.address().port}/rosters/seasons/2/roster-changes`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        playerId:210,fromTeamKey:21,replacementPlayerId:777777,replacementPlayerName:'New account',
        effectiveNow:true,effectiveAtUtc:'2099-01-01T00:00:00Z',localTime:'invalid client time',
        kind:'permanent',reason:'Replaced player from roster row',
      }),
    });
    assert.equal(response.status,200);
    const saved=f.league.prepare('SELECT * FROM SeasonRosterChanges ORDER BY ChangeId DESC LIMIT 1').get();
    assert.ok(Date.parse(saved.EffectiveAtUtc)>=before&&Date.parse(saved.EffectiveAtUtc)<=Date.now());
    assert.equal(f.league.prepare('SELECT PlayerName FROM PlayerInfo WHERE PlayerId=777777').get().PlayerName,'New account');
    assert.equal(f.league.prepare('SELECT Slot FROM TeamRosterPlayers WHERE TeamSubmissionId=21 AND PlayerId=777777').get().Slot,0);
    assert.equal(f.league.prepare('SELECT 1 FROM TeamRosterPlayers WHERE TeamSubmissionId=21 AND PlayerId=210').get(),undefined);
    assert.equal(f.refreshes(),1);
  }finally{if(server){server.closeAllConnections();await new Promise(done=>server.close(done));}f.close();}
});

const proposed={seasonId:2,teamKey:21,outgoingId:211,incomingId:9999,incomingName:'A new player',incomingMmr:6400,note:'Available for playoffs'};
function replacementRequests(f) {
  f.league.exec('ALTER TABLE SeasonTeamPlayers ADD COLUMN MMR INTEGER; UPDATE SeasonTeamPlayers SET MMR=6200 WHERE PlayerId=211;');
  return createRosterReplacementRequests({db:f.league,schedules:f.schedules});
}

test('captain requests are scoped to their current roster and never expose recorded MMR to captains',async()=>{
  const f=fixture();let server;
  try {
    const requests=replacementRequests(f),app=express();app.use(express.json());
    app.use((req,_res,next)=>{
      const actor=req.get('account');
      req.isAuthenticated=()=>Boolean(actor);
      if(actor)req.user={id:String(76561197960265728n+BigInt(actor))};
      next();
    });
    app.use('/team-manager',createTeamManagerRouter({league:f.league,requests}));
    app.use('/admin/rosters',(req,res,next)=>req.get('account')==='99'?next():res.sendStatus(403),
      createAdminRosterRouter({league:f.league,schedules:f.schedules,requests}));
    server=app.listen(0,'127.0.0.1');await new Promise(done=>server.once('listening',done));
    const base=`http://127.0.0.1:${server.address().port}/team-manager`;
    const submit=(account,body=proposed)=>fetch(base+'/replacement-requests',{method:'POST',headers:{account,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await fetch(base)).status,401);
    assert.equal((await fetch(base+'/players?search=211',{headers:{account:'211'}})).status,403);
    assert.equal((await submit('211')).status,403);
    assert.equal((await submit('220')).status,403);
    assert.equal((await submit('210',{...proposed,outgoingId:221})).status,409);
    const response=await submit('210');
    assert.equal(response.status,201);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    const payload=await response.json();
    assert.deepEqual(payload.teams.map(team=>team.key),[21]);
    assert.equal(payload.teams[0].requests[0].Status,'pending');
    assert.doesNotMatch(JSON.stringify(payload),/6200|6400|OutgoingMMR|IncomingMMR/);
    assert.equal((await submit('210')).status,409);
    assert.equal(requests.pending()[0].OutgoingMMR,6200);
    assert.equal(f.refreshes(),0);
    assert.equal(f.league.prepare('SELECT PlayerId FROM TeamRosterPlayers WHERE TeamSubmissionId=21 AND Slot=1').pluck().get(),211);
    const decisionUrl=`${base.replace('/team-manager','/admin/rosters')}/replacement-requests/${payload.requestId}/decision`;
    const approve=account=>fetch(decisionUrl,{method:'POST',headers:{account,'Content-Type':'application/json'},body:JSON.stringify({decision:'approved'})});
    assert.equal((await approve('210')).status,403);
    assert.equal((await approve('99')).status,200);
    assert.equal(f.league.prepare('SELECT PlayerId FROM TeamRosterPlayers WHERE TeamSubmissionId=21 AND Slot=1').pluck().get(),9999);
    const grant=account=>fetch(base+'/co-captains',{method:'PUT',headers:{account,'Content-Type':'application/json'},
      body:JSON.stringify({seasonId:2,teamKey:21,playerId:212,enabled:true})});
    assert.equal((await grant('212')).status,403);
    const access=await grant('210');
    assert.equal(access.status,200);
    assert.deepEqual((await access.json()).teams[0].coCaptainIds,[212]);
    const delegated=await(await fetch(base,{headers:{account:'212'}})).json();
    assert.equal(delegated.teams[0].key,21);
    assert.equal(delegated.teams[0].captainId,210);
  }finally{if(server){server.closeAllConnections();await new Promise(done=>server.close(done));}f.close();}
});

test('approvals apply one roster change after commit, while denial and stale approval leave the roster alone',()=>{
  const f=fixture();
  try {
    const requests=replacementRequests(f),requestId=requests.submit('210',proposed,now);
    const realChanged=f.schedules.changed;
    f.schedules.changed=season=>{assert.equal(f.league.inTransaction,false);realChanged(season);};
    const approved=requests.decide(requestId,'approved','99',now);
    assert.ok(approved.changeId);
    assert.throws(()=>requests.decide(requestId,'approved','99',now),/already been reviewed/);
    assert.equal(f.league.prepare('SELECT PlayerId FROM TeamRosterPlayers WHERE TeamSubmissionId=21 AND Slot=1').pluck().get(),9999);
    assert.equal(f.league.prepare('SELECT ActorId FROM SeasonRosterChanges WHERE ChangeId=?').pluck().get(approved.changeId),'99');
    const stale=requests.submit('210',{...proposed,outgoingId:212,incomingId:9998},now);
    replace(f,{playerId:212});
    assert.throws(()=>requests.decide(stale,'approved','99',now),/position has changed/);
    assert.equal(requests.pending()[0].RequestId,stale);
    assert.equal(requests.decide(stale,'denied','99',now).status,'denied');
    assert.equal(requests.pending().length,0);
    assert.equal(f.refreshes(),2);
    assert.deepEqual(requests.overview('210').teams[0].requests.map(row=>row.Status),['denied','approved']);
  }finally{f.close();}
});

test('Discord notices are sent once with the team and available MMRs, and failed delivery stays queued',async()=>{
  const f=fixture();
  try {
    const requests=replacementRequests(f),requestId=requests.submit('210',proposed,now);
    const posts=[];
    const client={channels:{fetch:async id=>{
      assert.equal(id,'staff-channel');
      return {isSendable:()=>true,send:async payload=>{posts.push(payload);throw Error('Temporary Discord failure');}};
    }}};
    const notify=createRosterRequestNotifier({db:f.league,client,channelId:'staff-channel'});
    await assert.rejects(notify,/Temporary Discord failure/);
    assert.equal(await notify(),0);
    assert.equal(requests.pending()[0].DiscordMessageId,null);
    f.league.prepare('UPDATE RosterReplacementRequests SET DiscordRetryAtUtc=? WHERE RequestId=?').run(now.toISOString(),requestId);
    client.channels.fetch=async()=>({isSendable:()=>true,send:async payload=>{posts.push(payload);return {id:'posted-message'};}});
    assert.equal(await notify(),1);
    assert.equal(await notify(),0);
    assert.equal(posts[1].nonce,posts[0].nonce);
    assert.deepEqual(posts[1].allowedMentions,{parse:[]});
    const payload=JSON.stringify(posts[1]);
    assert.match(payload,/Team 21/);assert.match(payload,/Player 211/);
    assert.match(payload,/6,200 recorded MMR/);assert.match(payload,/6,400 reported MMR/);
    assert.doesNotMatch(payload,/Available for playoffs/);
    assert.equal(requests.pending()[0].DiscordMessageId,'posted-message');
  }finally{f.close();}
});

test('Team Manager positions reject another captain and stale orders, and preserve saved roster membership',()=>{
  const f=fixture();
  try {
    const requests=replacementRequests(f),team=requests.overview('210').teams[0];
    const body={seasonId:2,teamKey:21,expectedRoster:team.slots,expectedOrder:team.order,order:[1,0,2,3,4]};
    assert.throws(()=>requests.reorder('220',body),{status:403});
    requests.reorder('210',body);
    const saved=requests.overview('210').teams[0];
    assert.equal(saved.players[0].id,211);
    assert.deepEqual(saved.slots,team.slots);
    assert.throws(()=>requests.reorder('210',body),/positions changed/);
    assert.equal(f.refreshes(),0);
  }finally{f.close();}
});

test('co-captains share Team Manager access, lose it on roster departure and succeed a departing primary captain',()=>{
  const f=fixture();
  try {
    const requests=replacementRequests(f);
    const grant=(actor,playerId,enabled=true)=>requests.setCoCaptain(actor,{seasonId:2,teamKey:21,playerId,enabled},now);
    assert.throws(()=>grant('211',212),{status:403});
    assert.throws(()=>grant('210',220),/confirmed player on this team/);
    assert.throws(()=>grant('210',210),/another teammate/);
    grant('210',211);
    grant('211',212);
    assert.deepEqual(requests.overview('211').teams[0].coCaptainIds,[211,212]);
    assert.ok(requests.submit('211',{...proposed,outgoingId:213},now));
    grant('211',212,false);
    assert.deepEqual(requests.overview('212').teams,[]);
    grant('210',212);
    replace(f);
    assert.deepEqual(requests.overview('210').teams,[]);
    const active=requests.overview('211').teams[0];
    assert.equal(active.captainId,211);
    assert.deepEqual(active.coCaptainIds,[212]);
    assert.equal(new TeamRosterStore(f.league).forSubmission(21).CaptainId,211);
    f.schedules.changeRoster(2,{playerId:212,fromTeamKey:21,effectiveAtUtc,reason:'Left the team'},'99',now);
    assert.deepEqual(requests.overview('212').teams,[]);
    f.schedules.changeRoster(2,{playerId:212,toTeamKey:21,slot:2,effectiveAtUtc:'2026-10-15T01:00:00Z',reason:'Rejoined the team'},'99',now);
    assert.deepEqual(requests.overview('212').teams,[]);
    assert.deepEqual(requests.overview('211').teams[0].coCaptainIds,[]);
  }finally{f.close();}
});

test('captain schedule requests require the captain and admin at their respective endpoints',async()=>{
  const f=fixture();let server;
  try {
    const requests=replacementRequests(f),captainSchedules=createCaptainScheduleRequests({db:f.league,schedules:f.schedules});
    const app=express();app.use(express.json());
    app.use((req,_res,next)=>{
      const actor=req.get('account');
      req.isAuthenticated=()=>Boolean(actor);
      if(actor)req.user={id:String(76561197960265728n+BigInt(actor))};
      next();
    });
    app.use('/team-manager',createTeamManagerRouter({league:f.league,requests,captainSchedules}));
    app.use('/admin/matches',(req,res,next)=>req.get('account')==='99'?next():res.sendStatus(403),
      createAdminMatchRouter({league:f.league,schedules:f.schedules,captainSchedules}));
    server=app.listen(0,'127.0.0.1');await new Promise(done=>server.once('listening',done));
    const base=`http://127.0.0.1:${server.address().port}`;
    const send=(path,account,body)=>fetch(base+path,{method:body?'POST':'GET',headers:{account,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
    const read=await(await send('/team-manager/schedule?seasonId=2&teamKey=21','210')).json();
    assert.ok(read.opponents.every(item=>item.key!==21));
    assert.equal((await send('/team-manager/schedule?seasonId=2&teamKey=21','220')).status,403);
    const future=new Date(Date.now()+24*3600000).toISOString().slice(0,10)+'T20:00';
    const body={seasonId:2,teamKey:21,opponentKey:23,stage:'regular',bestOf:2,localTime:future};
    assert.equal((await send('/team-manager/schedule','220',body)).status,403);
    assert.equal((await send('/team-manager/schedule','210',{...body,opponentKey:21})).status,400);
    const response=await send('/team-manager/schedule','210',body);
    assert.equal(response.status,201);
    const {requestId,upcoming}=await response.json();
    assert.equal(upcoming.some(event=>event.OpponentKey===23),false);
    const adminPath=`/admin/matches/seasons/2/captain-requests/${requestId}/decision`;
    assert.equal((await send(adminPath,'210',{decision:'approved'})).status,403);
    assert.equal((await send(adminPath,'99',{decision:'approved'})).status,200);
    const updated=await(await send('/team-manager/schedule?seasonId=2&teamKey=21','210')).json();
    assert.equal(updated.upcoming.find(event=>event.OpponentKey===23).BestOf,2);
    assert.equal(updated.requests[0].Status,'approved');
    assert.equal(f.refreshes(),1);
  }finally{if(server){server.closeAllConnections();await new Promise(done=>server.close(done));}f.close();}
});

test('captain requests default to BO3 in playoffs and use the configured final for the matching opponent',()=>{
  const f=fixture();
  try {
    f.league.exec(`CREATE TABLE IF NOT EXISTS LeagueStageBoundaries(LeagueId INTEGER,GroupEndMatchId INTEGER,TieBreakerEndMatchId INTEGER);
      INSERT OR REPLACE INTO LeagueStageBoundaries VALUES(200,10,20);
      CREATE TABLE IF NOT EXISTS PlayoffBracket(LeagueId INTEGER,PlayoffStructure TEXT);`);
    f.league.prepare('INSERT INTO PlayoffBracket VALUES(200,?)').run(JSON.stringify({
      upperBracket:[{matches:[{team1Id:2000021,team2Id:2000022}]}],
      grandFinals:[{team1Id:2000023,team2Id:2000021,bestOf:7}]}));
    const requests=createCaptainScheduleRequests({db:f.league,schedules:f.schedules});
    const season={SeasonId:2,ExternalLeagueId:200};
    const options=requests.read(season,21,now);
    assert.equal(options.stage,'playoff');
    assert.equal(options.formats[0],3);
    assert.deepEqual(options.opponents.find(row=>row.key===22).formats,[3]);
    assert.throws(()=>requests.submit(season,21,{opponentKey:22,stage:'playoff',bestOf:5,localTime:'2026-10-19T20:00'},'210',now),/series format/);
    assert.equal(options.opponents.find(row=>row.key===23).bestOf,7);
    const requestId=requests.submit(season,21,{opponentKey:23,stage:'playoff',localTime:'2026-10-19T20:00'},'210',now);
    const {eventId}=requests.decide(2,requestId,'approved','99',now);
    assert.equal(f.schedules.get(eventId).BestOf,7);
  }finally{f.close();}
});

test('schedule approval links duplicate Discord posts and rescheduling keeps the same fixture and checks its revision',()=>{
  const f=fixture();
  try {
    const captainSchedules=createCaptainScheduleRequests({db:f.league,schedules:f.schedules});
    const season={SeasonId:2,ExternalLeagueId:200};
    const body={opponentKey:23,stage:'regular',bestOf:2,localTime:'2026-10-19T20:00'};
    const requestId=captainSchedules.submit(season,21,body,'210',now);
    assert.throws(()=>captainSchedules.submit(season,23,{...body,opponentKey:21},'230',now),/already have a pending request/);
    const {eventId}=captainSchedules.decide(2,requestId,'approved','99',now);
    let event=f.schedules.get(eventId);
    assert.equal(event.ScheduledStartUtc,'2026-10-20T00:00:00.000Z');
    assert.equal(f.schedules.ingest({messageId:'12345',channelId:'1',content:'2000023 vs 2000021 2026-10-19 8 PM ET',authoredAt:now.toISOString()},2,now).eventId,eventId);
    assert.equal(f.schedules.get(eventId).Revision,event.Revision);
    const postponed={...body,eventId,revision:event.Revision,localTime:'2026-10-20T21:00'};
    const postponement=captainSchedules.submit(season,21,postponed,'210',now);
    assert.equal(f.schedules.get(eventId).ScheduledStartUtc,event.ScheduledStartUtc);
    assert.equal(captainSchedules.decide(2,postponement,'approved','99',now).eventId,eventId);
    event=f.schedules.get(eventId);
    assert.equal(event.ScheduledStartUtc,'2026-10-21T01:00:00.000Z');
    const stale=captainSchedules.submit(season,21,{...postponed,revision:event.Revision,localTime:'2026-10-21T21:00'},'210',now);
    f.schedules.save(2,{eventId,revision:event.Revision,team1Key:21,team2Key:23,stage:'regular',bestOf:2,scheduledStartUtc:'2026-10-23T01:00:00.000Z'},'99',now);
    assert.throws(()=>captainSchedules.decide(2,stale,'approved','99',now),/fixture changed/);
    captainSchedules.decide(2,stale,'denied','99',now);
    assert.equal(f.schedules.get(eventId).ScheduledStartUtc,'2026-10-23T01:00:00.000Z');
    assert.equal(f.refreshes(),3);
  }finally{f.close();}
});
