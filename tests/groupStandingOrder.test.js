import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import express from 'express';
import {ensureQualificationSchema} from '../config/qualificationStore.js';
import {readGroupStandingOrder, saveGroupStandingOrder} from '../config/groupStandingOrder.js';
import {standingTeamKey} from '../shared/groupStandingOrder.js';
import {createGroupStandingOrderRouter} from '../routes/groupStandingOrderRoutes.js';
import {createQualificationStageRouter} from '../routes/qualificationStageRoutes.js';
import {readQualificationStage} from '../config/tiebreakerStage.js';
import {getAppStandingsPayload} from '../routes/utility/standingsResponses.js';

function fixture() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE LeagueStageBoundaries(LeagueId INTEGER PRIMARY KEY,GroupEndMatchId INTEGER,TieBreakerEndMatchId INTEGER);
    CREATE TABLE MatchTeam(MatchId INTEGER PRIMARY KEY,TeamRad INTEGER,TeamDire INTEGER,WinnerId INTEGER);
    CREATE TABLE MatchLeague(LeagueId INTEGER,MatchId INTEGER);
    CREATE TABLE Actions(Message TEXT);`);
  ensureQualificationSchema(db);
  const raw = [1,2].map(group => ({LeagueId:100, GroupId:group, GroupName:`Group ${group}`, teams:[
    {TeamId:group*10+1, TeamName:`Leader ${group}`, Wins:4, Losses:0, Score:8},
    {TeamId:group*10+2, TeamName:`Tied A ${group}`, Wins:2, Losses:2, Score:4},
    {TeamId:group*10+3, TeamName:`Tied B ${group}`, Wins:2, Losses:2, Score:4},
  ]}));
  const getStats = group => readGroupStandingOrder(db, group.LeagueId, group.GroupId,
    raw.find(row => row.GroupId === group.GroupId).teams).teams;
  const getGroups = () => raw.map(group => ({...group, teams:getStats(group)}));
  const rules = {QualificationPlan:{version:1,groups:[1,2].map(group => ({group,rows:['upper','tie:upper','lower']})),
    tiebreakers:[{id:'upper',name:'Upper tiebreaker',bestOf:1,upper:1,lower:1,eliminated:0}]}};
  const options = {db, getActiveLeague:()=>({LeagueId:100}), getGroups, getRules:()=>rules,
    audit:(_type,message)=>db.prepare('INSERT INTO Actions VALUES(?)').run(message)};
  return {db, raw, getStats, getGroups, rules, options};
}
const order = teams => teams.map(standingTeamKey);

test('tied finishing order persists independently of records, survives sorting and scopes to league/group', async () => {
  const f = fixture();
  try {
    const before = structuredClone(f.raw);
    const state = readGroupStandingOrder(f.db,100,1,f.raw[0].teams);
    saveGroupStandingOrder(f.db,100,1,f.raw[0].teams,{revision:state.revision,order:['team:11','team:13','team:12']});
    const saved = readGroupStandingOrder(f.db,100,1,f.raw[0].teams);
    assert.equal(saved.applied,true); assert.deepEqual(order(saved.teams),['team:11','team:13','team:12']);
    assert.deepEqual(f.raw,before,'real records are not modified');
    assert.deepEqual(order(f.getGroups()[1].teams),['team:21','team:22','team:23']);
    assert.equal(readGroupStandingOrder(f.db,200,1,f.raw[0].teams).applied,false);
    const payload = await getAppStandingsPayload({getLeagueRules:()=>f.rules,getLeagueLeaderboard:()=>f.raw,getGroupStats:f.getStats},100);
    assert.deepEqual(payload.groups[0].teams.map(team => [team.teamId,team.qualification]),[[11,'upper'],[13,'tiebreaker'],[12,'lower']]);
    assert.deepEqual(payload.groups[0].teams.map(team => [team.wins,team.losses,team.neustadtl]),[[4,0,8],[2,2,4],[2,2,4]]);
    assert.throws(()=>saveGroupStandingOrder(f.db,100,1,f.raw[0].teams,{revision:state.revision,order:order(state.teams)}),/standings changed/);
    saveGroupStandingOrder(f.db,100,1,saved.teams,{revision:saved.revision,clear:true});
    assert.equal(f.getStats(f.raw[0])[1].TeamId,12);
  } finally { f.db.close(); }
});

test('unequal records, missing/duplicate entrants and stale standings are rejected; changed records invalidate saved order', () => {
  const f = fixture();
  try {
    const teams = f.raw[0].teams;
    let state = readGroupStandingOrder(f.db,100,1,teams);
    for (const invalid of [['team:13','team:12','team:11'],['team:11','team:12'],['team:11','team:12','team:12'],['team:11','team:12','team:999']])
      assert.throws(()=>saveGroupStandingOrder(f.db,100,1,teams,{revision:state.revision,order:invalid}),/Only teams tied|every team/);
    for (const field of ['Wins','Losses','Score']) {
      teams[2][field]++;
      state = readGroupStandingOrder(f.db,100,1,teams);
      assert.throws(()=>saveGroupStandingOrder(f.db,100,1,teams,{revision:state.revision,order:['team:11','team:13','team:12']}),/Only teams tied/);
      teams[2][field]--;
    }
    state = readGroupStandingOrder(f.db,100,1,teams);
    saveGroupStandingOrder(f.db,100,1,teams,{revision:state.revision,order:['team:11','team:13','team:12']});
    teams[1].Score++;
    const changed = readGroupStandingOrder(f.db,100,1,teams);
    assert.equal(changed.applied,false); assert.equal(changed.stale,true);
    assert.deepEqual(order(changed.teams),order(teams));
    teams.push({TeamId:null,EntryId:55,TeamName:'Unlinked team',Wins:0,Losses:0,Score:0});
    assert.equal(readGroupStandingOrder(f.db,100,1,teams).stale,true);
  } finally { f.db.close(); }
});

test('unlinked group entries can be ordered without a Dota team ID', () => {
  const f = fixture();
  try {
    const teams = [{EntryId:10,TeamName:'A',Wins:0,Losses:0,Score:0},{EntryId:20,TeamName:'B',Wins:0,Losses:0,Score:0}];
    const state = readGroupStandingOrder(f.db,100,1,teams);
    saveGroupStandingOrder(f.db,100,1,teams,{revision:state.revision,order:['entry:20','entry:10']});
    assert.deepEqual(order(readGroupStandingOrder(f.db,100,1,teams).teams),['entry:20','entry:10']);
  } finally { f.db.close(); }
});

test('admin API saves audited order and stage transition freezes the correct tiebreaker entrants and group ranks', async () => {
  const f = fixture(); let server;
  try {
    const app = express(); app.use(express.json());
    app.use((req,res,next)=>req.headers['x-admin']==='1' ? next() : res.sendStatus(403));
    app.use(createGroupStandingOrderRouter(f.options));
    app.use(createQualificationStageRouter({...f.options,getLastMatch:()=>({MatchId:100})}));
    server = app.listen(0,'127.0.0.1'); await new Promise(done=>server.once('listening',done));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = {'x-admin':'1','Content-Type':'application/json'};
    const post = (path,body) => fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});
    assert.equal((await fetch(base+'/groupStandingOrder/1')).status,403);
    assert.equal((await fetch(base+'/groupStandingOrder/999',{headers})).status,404);
    const before = await (await fetch(base+'/groupStandingOrder/1',{headers})).json();
    assert.equal(before.locked,false); assert.equal(before.teams[1].TiebreakerPool.upper,1);
    const body = {leagueId:100,groupId:1,revision:before.revision,order:['team:11','team:13','team:12']};
    assert.equal((await post('/groupStandingOrder',{...body,leagueId:200})).status,409);
    const saved = await post('/groupStandingOrder',body); assert.equal(saved.status,200);
    const state = await saved.json(); assert.equal(state.teams[1].TeamId,13); assert.equal(state.applied,true);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM Actions').get().n,1);
    assert.equal((await post('/groupStandingOrder',body)).status,409);
    const activated = await post('/activateTiebreakers',{leagueId:100}); assert.equal(activated.status,200);
    const snapshot = readQualificationStage(f.db,100).snapshot;
    assert.deepEqual(snapshot.pools[0].teams.map(team=>team.TeamId),[13,22]);
    assert.deepEqual(snapshot.teams.filter(team=>team.GroupId===1).map(team=>[team.TeamId,team.GroupRank,team.Qualification]),
      [[11,1,'upper'],[13,2,'tiebreaker'],[12,3,'lower']]);
    assert.equal((await post('/groupStandingOrder',{...body,revision:state.revision,clear:true})).status,409);
    assert.equal((await (await fetch(base+'/groupStandingOrder/1',{headers})).json()).locked,true);
    f.raw[0].teams.reverse();
    assert.deepEqual(readQualificationStage(f.db,100).snapshot.pools[0].teams.map(team=>team.TeamId),[13,22]);
  } finally { if (server) {server.closeAllConnections(); await new Promise(done=>server.close(done));} f.db.close(); }
});

test('failed audit rolls back finishing order', async () => {
  const f = fixture();
  try {
    const state = readGroupStandingOrder(f.db,100,1,f.raw[0].teams);
    assert.throws(()=>f.db.transaction(()=>{
      saveGroupStandingOrder(f.db,100,1,f.raw[0].teams,{revision:state.revision,order:['team:11','team:13','team:12']});
      throw Error('Audit failed');
    })(),/Audit failed/);
    assert.equal(readGroupStandingOrder(f.db,100,1,f.raw[0].teams).applied,false);
  } finally { f.db.close(); }
});
