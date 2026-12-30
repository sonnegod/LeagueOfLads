import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import express from 'express';
import {createSurveyStore,readOpenSurveyLinks} from '../config/surveyStore.js';
import {createSurveyRoutes} from '../routes/surveyRoutes.js';
import {ensurePendingRosterSchema} from '../config/pendingRosterSlots.js';

const now = new Date('2026-12-17T20:00:00.000Z');
const activeSurvey = {
  title:'Season awards',requireSignIn:true,anonymous:true,opensAt:'2026-12-17T12:00',closesAt:'2026-12-17T18:00',seasonId:3,
  questions:[{prompt:'Season MVP',type:'ranked_players'},{prompt:'Favorite teammate?',type:'player'},{prompt:'Any feedback?',type:'text'}],
};
const ballot = {answers:[[11,12,13],12,'Great season']};
const account = accountId=>({accountId:String(accountId),displayName:'Steam name'});

function fixture(t) {
  const db = new Database(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE PlayerInfo(PlayerId INTEGER PRIMARY KEY,PlayerName TEXT);
    CREATE TABLE LeagueSeasons(SeasonId INTEGER PRIMARY KEY,LeagueName TEXT,Status TEXT);
    CREATE TABLE SeasonTeams(TeamSubmissionId INTEGER PRIMARY KEY,SeasonId INTEGER,TeamName TEXT);
    CREATE TABLE TeamRosterPlayers(TeamSubmissionId INTEGER,PlayerId INTEGER,Slot INTEGER);
    CREATE TABLE SeasonTeamPlayers(TeamSubmissionId INTEGER,PlayerId INTEGER,Slot INTEGER);
    INSERT INTO PlayerInfo VALUES(11,'Player A'),(12,'Player B'),(13,'Player C'),(14,'Player TBD');
    INSERT INTO LeagueSeasons VALUES(2,'Prior season','ended'),(3,'Current season','active');
    INSERT INTO SeasonTeams VALUES(1,3,'A team'),(2,3,'B team');
    INSERT INTO TeamRosterPlayers VALUES(1,11,0),(1,12,1),(1,14,2),(2,13,0);`);
  ensurePendingRosterSchema(db);
  db.prepare(`INSERT INTO SeasonPendingRosterSlots (TeamSubmissionId,Slot,EstimatedMMR,CreatedAtUtc,UpdatedAtUtc) VALUES (1,2,6000,?,?)`)
    .run(now.toISOString(),now.toISOString());
  const store = createSurveyStore(db,{secret:'survey tests use a locally scoped secret'});
  return {db,store};
}

test('survey creation validates the window and snapshots confirmed players from the current or most recently completed season',t=>{
  const {db,store} = fixture(t);
  assert.throws(()=>store.create({...activeSurvey,closesAt:activeSurvey.opensAt},now),/after the opening/);
  assert.throws(()=>store.create({...activeSurvey,opensAt:'2026-11-01T01:30'},now),/occurs twice/);
  assert.throws(()=>store.create({...activeSurvey,seasonId:2},now),/season changed/);
  assert.throws(()=>store.create({...activeSurvey,questions:[{prompt:'Bad type',type:['text']}]},now),/supported answer type/);
  const survey = store.create(activeSurvey,now);
  assert.equal(survey.opensAt,'2026-12-17T17:00:00.000Z');
  assert.deepEqual(survey.players.map(player=>player.id),[11,12,13]);
  db.exec("UPDATE LeagueSeasons SET Status='ended'; UPDATE PlayerInfo SET PlayerName='Renamed' WHERE PlayerId=13;");
  assert.equal(store.candidates().season.id,3);
  assert.equal(store.detail(survey.id,now).players[2].name,'Player C');
  assert.ok(!store.view(survey.id,account(11),new Date('2026-12-17T16:00Z')).questions);
  assert.ok(!store.view(survey.id,account(11),new Date('2026-12-17T23:00Z')).questions);
});

test('homepage survey links include only current response windows and sort by closing time',t=>{
  const {db,store} = fixture(t);
  const later = store.create({...activeSurvey,title:'Closing later'},now);
  const first = store.create({...activeSurvey,title:'Opening now',opensAt:'2026-12-17T15:00',closesAt:'2026-12-17T16:00'},now);
  store.create({...activeSurvey,title:'Already closed',closesAt:'2026-12-17T15:00'},now);
  store.create({...activeSurvey,title:'Upcoming',opensAt:'2026-12-17T15:30'},now);
  assert.deepEqual(readOpenSurveyLinks(db,now),[first,later].map(({id,title,closesAt})=>({id,title,closesAt})));
  assert.deepEqual(readOpenSurveyLinks(db,new Date('2026-12-18T01:00:00Z')),[]);
});

test('deleting an open survey removes only its ballots and public link and records the deletion',t=>{
  const {db,store} = fixture(t);
  const deleted = store.create(activeSurvey,now), kept = store.create({...activeSurvey,title:'Still open'},now);
  for (const survey of [deleted,kept]) store.submit(survey.id,account(11),ballot,now);
  const audit = [];
  const admin = createSurveyStore(db,{secret:'test',audit:(...args)=>audit.push(args)});
  assert.throws(()=>admin.deleteOpenSurvey(deleted.id,new Date(Date.parse(deleted.opensAt)-1)),{status:409});
  assert.throws(()=>admin.deleteOpenSurvey(deleted.id,new Date(deleted.closesAt)),{status:409});
  assert.deepEqual(admin.deleteOpenSurvey(deleted.id,now),{id:deleted.id,deletedResponses:1});
  assert.deepEqual(audit,[['Survey Deleted',`Deleted survey ${deleted.id} and 1 response(s)`]]);
  assert.deepEqual(readOpenSurveyLinks(db,now).map(s=>s.id),[kept.id]);
  assert.deepEqual(store.list(now).map(s=>s.id),[kept.id]);
  assert.deepEqual(db.prepare('SELECT SurveyId FROM SurveyResponses').pluck().all(),[kept.id]);
  assert.throws(()=>admin.deleteOpenSurvey(deleted.id,now),{status:404});
});

test('a failed deletion audit rolls back both survey and response removal',t=>{
  const {db,store} = fixture(t);
  const {id} = store.create(activeSurvey,now);
  store.submit(id,account(11),ballot,now);
  const admin = createSurveyStore(db,{secret:'test',audit:()=>{throw new Error('Audit unavailable');}});
  assert.throws(()=>admin.deleteOpenSurvey(id,now),/Audit unavailable/);
  assert.equal(store.results(id,null,now).total,1);
});

test('anonymous ranked responses enforce the period, unique ballots, eligibility and ties without exposing names',t=>{
  const {db,store} = fixture(t);
  const {id} = store.create(activeSurvey,now);
  assert.throws(()=>store.submit(id,{guestId:'guest'},ballot,now),{status:401});
  assert.throws(()=>store.submit(id,account(11),ballot,new Date('2026-12-17T23:00:00Z')),{status:409});
  assert.throws(()=>store.submit(id,account(11),{answers:[[11,12,12],12,'Hi']},now),/three different players/);
  assert.throws(()=>store.submit(id,account(11),{answers:[[11,12,14],12,'Hi']},now),/three different players/);
  assert.throws(()=>store.submit(id,account(11),{answers:[[11,12,13],12,'   ']},now),/text answer/);
  store.submit(id,account(11),{...ballot,name:'Do not store'},now);
  store.submit(id,account(12),{answers:[[12,11,13],12,'Good games']},now);
  assert.throws(()=>store.submit(id,account(11),ballot,now),/already been recorded/);
  const {responses,rankings,total} = store.results(id,null,now);
  assert.equal(total,2);
  assert.deepEqual(rankings[0].map(row=>[row.playerId,row.rank,row.points,row.placements]),[
    [11,1,5,[1,1,0]],[12,1,5,[1,1,0]],[13,3,2,[0,0,2]],
  ]);
  assert.deepEqual(rankings[1].map(row=>[row.playerId,row.points]),[[12,2]]);
  assert.ok(responses.every(row=>row.name===null&&!Object.hasOwn(row,'voterKey')));
  assert.ok(db.prepare('SELECT VoterKey FROM SurveyResponses').pluck().all().every(key=>/^[a-f0-9]{64}$/.test(key)));
  assert.equal(store.view(id,account(11),now).hasResponded,true);
});

test('ranked role filters use snapshotted signup slots and enforce eligibility even alongside an open player question',t=>{
  const {db,store} = fixture(t);
  db.exec(`INSERT INTO SeasonTeams VALUES(3,3,'C team');
    INSERT INTO PlayerInfo VALUES(15,'Replacement'),(16,'Player D');
    INSERT INTO TeamRosterPlayers VALUES(1,15,3),(3,16,0);
    INSERT INTO SeasonTeamPlayers VALUES(1,11,1),(1,12,0),(1,14,2),(2,13,1),(3,16,1);`);
  const onlyRole = {...activeSurvey,questions:[{prompt:'Best Pos 2',type:'ranked_players',signupRole:2}]};
  assert.throws(()=>store.create({...onlyRole,questions:[{...onlyRole.questions[0],signupRole:6}]},now),/valid signup role/);
  assert.throws(()=>store.create({...onlyRole,questions:[{...onlyRole.questions[0],signupRole:1}]},now),/three|at least 3/);

  const roleSurvey = store.create(onlyRole,now);
  assert.deepEqual(roleSurvey.players.map(player=>player.id),[11,13,16]);
  const mixedSurvey = store.create({...onlyRole,questions:[...onlyRole.questions,{prompt:'Favorite player overall?',type:'player'}]},now);
  assert.ok(mixedSurvey.players.some(player=>player.id===15&&player.signupRole===null));
  db.exec('UPDATE SeasonTeamPlayers SET Slot=4 WHERE PlayerId=11;');
  assert.throws(()=>store.submit(mixedSurvey.id,account(11),{answers:[[12,13,16],15]},now),/signed up for Pos 2/);
  store.submit(mixedSurvey.id,account(11),{answers:[[11,13,16],15]},now);
  assert.equal(store.results(mixedSurvey.id,null,now).rankings[0][0].playerId,11);
});

test('an open survey can replace a ranked candidate in one save while preserving earlier ballots',t=>{
  const {db,store} = fixture(t);
  db.exec(`INSERT INTO SeasonTeamPlayers VALUES(1,11,1),(1,12,1),(2,13,1);
    INSERT INTO PlayerInfo VALUES(15,'Replacement');
    INSERT INTO TeamRosterPlayers VALUES(1,15,3);`);
  const {id,playerRevision:revision} = store.create({...activeSurvey,questions:[
    {prompt:'Best Pos 2',type:'ranked_players',signupRole:2},
  ]},now);
  assert.equal(store.list(now)[0].hasPlayers,true);
  const original = {answers:[[11,12,13]]};
  store.submit(id,account(11),original,now);
  const remove = {id:11,signupRole:2,excluded:true};
  const add = {id:15,signupRole:2,excluded:false,name:'  New name  '};
  assert.throws(()=>store.updatePlayers(id,{revision,changes:[remove]},now),/at least 3/);
  assert.throws(()=>store.updatePlayers(id,{revision,changes:[remove,{...add,id:14}]},now),/confirmed roster/);
  const audit = [];
  const admin = createSurveyStore(db,{secret:'test',audit:(...args)=>audit.push(args)});
  const updated = admin.updatePlayers(id,{revision,changes:[remove,add]},now);
  assert.notEqual(updated.playerRevision,revision);
  assert.deepEqual(audit,[['Survey Players Updated',`Updated survey ${id} for player IDs 11, 15`]]);
  assert.throws(()=>store.updatePlayers(id,{revision,changes:[remove]},now),/player list changed/);
  const players = store.view(id,account(12),now).players;
  assert.deepEqual(players.map(p=>p.id),[12,13,15]);
  assert.equal(players[2].name,'New name');
  assert.equal(store.candidates().players.find(p=>p.id===15).signupRole,null);
  assert.throws(()=>store.submit(id,account(12),original,now),/signed up for Pos 2/);
  assert.throws(()=>store.submit(id,account(11),original,now),/already been recorded/);
  store.submit(id,account(12),{answers:[[15,12,13]]},now);
  const results = store.results(id,null,now);
  assert.deepEqual(results.responses[1].answers,original.answers);
  assert.equal(results.survey.players.find(p=>p.id===11).name,'Player A');
  assert.equal(results.rankings[0].find(p=>p.playerId===11).points,3);
  assert.equal(results.rankings[0].find(p=>p.playerId===15).points,3);
});

function positionFixture(t) {
  const {db,store} = fixture(t);
  db.exec(`INSERT INTO SeasonTeamPlayers VALUES(1,11,0),(1,12,0),(2,13,0),(1,15,1),(2,16,1),(2,17,1);
    INSERT INTO PlayerInfo VALUES(15,'D'),(16,'E'),(17,'F');
    INSERT INTO TeamRosterPlayers VALUES(1,15,3),(2,16,1),(2,17,2);`);
  const questions = [1,2].map(signupRole=>({prompt:`Best Pos ${signupRole}`,type:'ranked_players',signupRole}));
  const changes = [{id:11,signupRole:2,excluded:false},{id:15,signupRole:1,excluded:false}];
  return {store,questions,changes};
}

test('position corrections carry original placements into the corrected dropdown and combine old and new votes',t=>{
  const {store,questions,changes} = positionFixture(t);
  const {id,playerRevision:revision} = store.create({...activeSurvey,questions:[...questions,...activeSurvey.questions]},now);
  const original = {answers:[[11,12,13],[16,17,15],[11,15,16],11,'Good games']};
  store.submit(id,account(11),original,now);
  const before = store.results(id,null,now);
  const updated = store.updatePlayers(id,{revision,changes},now);
  const corrected = store.results(id,null,now);
  assert.deepEqual(corrected.responses[0].answers,original.answers);
  assert.deepEqual(corrected.rankings.slice(2),before.rankings.slice(2));
  assert.deepEqual(corrected.responses[0].rankedPicks[0],[
    {playerId:12,place:2,source:0},{playerId:13,place:3,source:0},{playerId:15,place:3,source:1},
  ]);
  assert.deepEqual(corrected.responses[0].rankedPicks[1],[
    {playerId:11,place:1,source:0},{playerId:16,place:1,source:1},{playerId:17,place:2,source:1},
  ]);
  assert.deepEqual(corrected.rankings[0].map(p=>[p.playerId,p.points]),[[12,2],[13,1],[15,1]]);
  assert.deepEqual(corrected.rankings[1].map(p=>[p.playerId,p.points]),[[11,3],[16,3],[17,2]]);
  store.submit(id,account(12),{answers:[[12,13,15],[11,17,16],...original.answers.slice(2)]},now);
  const combined = store.results(id,null,now);
  assert.equal(combined.total,2);
  assert.deepEqual(combined.rankings[1][0],{playerId:11,points:6,rank:1,placements:[2,0,0]});
  assert.deepEqual(combined.rankings[0].find(p=>p.playerId===15).placements,[0,0,2]);
  assert.equal(combined.rankings.slice(0,2).flat().reduce((sum,p)=>sum+p.points,0),24);
  store.updatePlayers(id,{revision:updated.playerRevision,changes:changes.map(p=>({...p,signupRole:3-p.signupRole}))},now);
  const reverted = store.results(id,null,now);
  assert.equal(reverted.rankings[0].find(p=>p.playerId===11).points,6);
  assert.deepEqual(reverted.responses[1],before.responses[0]);
});

test('missing or ambiguous position questions leave historical votes in their original awards',t=>{
  const {store,questions,changes} = positionFixture(t);
  for (const awards of [[questions[0]],[...questions,{...questions[1],prompt:'Other Pos 2 award'}]]) {
    const {id,playerRevision:revision} = store.create({...activeSurvey,questions:awards},now);
    store.submit(id,account(11),{answers:awards.map(q=>q.signupRole===1?[11,12,13]:[15,16,17])},now);
    const before = store.results(id,null,now);
    store.updatePlayers(id,{revision,changes},now);
    const after = store.results(id,null,now);
    assert.deepEqual(after.rankings,before.rankings);
    assert.deepEqual(after.responses,before.responses);
  }
});

test('survey edits validate the complete position swap and reject invalid changes or inactive windows',t=>{
  const {store,questions,changes} = positionFixture(t);
  const {id,playerRevision:revision,opensAt,closesAt} = store.create({...activeSurvey,questions},now);
  const [first] = changes;
  const swap = {revision,changes};
  assert.throws(()=>store.updatePlayers(id,swap,new Date(Date.parse(opensAt)-1)),{status:409});
  assert.throws(()=>store.updatePlayers(id,swap,new Date(closesAt)),{status:409});
  for (const changes of [[],[first,first],[{...first,signupRole:6}],[{...first,name:'  '}],[first]]) {
    assert.throws(()=>store.updatePlayers(id,{revision,changes},now),{status:400});
  }
  store.updatePlayers(id,swap,now);
  assert.throws(()=>store.submit(id,account(12),{answers:[[11,12,13],[15,16,17]]},now),/Pos 1/);
  store.submit(id,account(12),{answers:[[15,12,13],[11,16,17]]},now);
  const text = store.create({...activeSurvey,questions:[activeSurvey.questions[2]]},now);
  assert.equal(store.list(now).find(s=>s.id===text.id).hasPlayers,false);
  assert.throws(()=>store.updatePlayers(text.id,swap,now),/no player questions/);
});

test('named surveys attribute signed-in responses to the site name and page through guest responses',t=>{
  const {store} = fixture(t);
  const {id} = store.create({...activeSurvey,anonymous:false,requireSignIn:false,questions:[activeSurvey.questions[2]]},now);
  const payload = {answers:['Feedback'],name:'Guest name'};
  store.submit(id,account(11),{...payload,name:'Imposter'},now);
  assert.throws(()=>store.submit(id,{guestId:'no-name'},{answers:['Hello']},now),/Enter a name/);
  for (let i=0;i<25;i++) store.submit(id,{guestId:`guest-${i}`},payload,now);
  const first = store.results(id,null,now);
  assert.equal(first.responses.length,25);
  assert.equal(first.responses[0].name,'Guest name');
  const older = store.results(id,first.nextBefore,now);
  assert.equal(older.responses.length,1);
  assert.equal(older.responses[0].name,'Player A');
});

test('public survey links accept guest answers with a scoped cookie and admin results require admin access',async t=>{
  const {store} = fixture(t);
  const app = express();
  app.use(express.json());
  const {publicRoutes,adminRoutes} = createSurveyRoutes({store,now:()=>now});
  app.use('/api/surveys',publicRoutes);
  app.use('/api/admin/surveys',(req,res,next)=>req.get('test-admin')==='yes'?next():res.sendStatus(403),adminRoutes);
  const server = app.listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const create = await fetch(`${base}/admin/surveys`,{method:'POST',headers:{'Content-Type':'application/json','test-admin':'yes'},
    body:JSON.stringify({...activeSurvey,requireSignIn:false})});
  assert.equal(create.status,201);
  const {survey} = await create.json();
  assert.equal((await fetch(`${base}/admin/surveys/${survey.id}/responses`)).status,403);
  const opened = await fetch(`${base}/surveys/${survey.id}`);
  assert.equal(opened.headers.get('cache-control'),'private, no-store');
  const cookie = opened.headers.get('set-cookie');
  assert.ok(cookie.includes(`Path=/api/surveys/${survey.id}`));
  assert.ok(cookie.includes('HttpOnly'));
  const submit = (headers={}) => fetch(`${base}/surveys/${survey.id}/responses`,{
    method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(ballot),
  });
  assert.equal((await submit()).status,409);
  assert.equal((await submit({cookie:cookie.split(';')[0]})).status,201);
  assert.equal((await submit({cookie:cookie.split(';')[0]})).status,409);
  assert.equal((await fetch(`${base}/surveys/${survey.id}/responses`)).status,404);
  const result = await (await fetch(`${base}/admin/surveys/${survey.id}/responses`,{headers:{'test-admin':'yes'}})).json();
  assert.equal(result.total,1);
  assert.equal(result.responses[0].name,null);
  const adminUrl = `${base}/admin/surveys/${survey.id}`;
  assert.equal((await fetch(`${base}/surveys/${survey.id}`,{method:'DELETE'})).status,404);
  assert.equal((await fetch(adminUrl,{method:'DELETE'})).status,403);
  const headers = {'test-admin':'yes'};
  const edit = {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    revision:survey.playerRevision,changes:[{id:11,name:'Corrected',signupRole:2,excluded:false}],
  })};
  assert.equal((await fetch(`${base}/surveys/${survey.id}/players`,edit)).status,404);
  assert.equal((await fetch(`${adminUrl}/players`,edit)).status,403);
  const saved = await fetch(`${adminUrl}/players`,{...edit,headers:{...headers,...edit.headers}});
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).survey.players[0].name,'Corrected');
  const deleted = await fetch(adminUrl,{method:'DELETE',headers});
  assert.equal(deleted.status,200);
  assert.deepEqual(await deleted.json(),{id:survey.id,deletedResponses:1});
  assert.equal((await fetch(`${base}/surveys/${survey.id}`)).status,404);
  assert.equal((await submit({cookie:cookie.split(';')[0]})).status,404);
  assert.equal((await fetch(`${adminUrl}/responses`,{headers})).status,404);
});
