import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import express from 'express';
import {SiteAnalyticsStore} from '../config/siteAnalyticsStore.js';
import {analyticsPlayerDirectory,initializeSiteAnalytics} from '../config/siteAnalytics.js';
import {createSiteManagementRouter} from '../routes/siteManagementRoutes.js';
import {createHmac} from 'node:crypto';

const steam=id=>(76561197960265728n+BigInt(id)).toString();
function directoryFixture() {
  const db=new Database(':memory:');
  db.exec(`CREATE TABLE Logins(SteamID INTEGER PRIMARY KEY,Username TEXT);
    CREATE TABLE PlayerInfo(PlayerId INTEGER PRIMARY KEY,PlayerName TEXT);
    INSERT INTO Logins VALUES(1,'Steam Alpha'),(2,'Steam Beta'),(3,'Steam numeric'),(4294967295,'Invalid');
    INSERT INTO PlayerInfo VALUES(1,'League Alpha'),(3,12345),(4,'Player who has not signed in');`);
  return db;
}

function legacyHistory(store){
  const known=createHmac('sha256',store.salt).update(`player:${steam(1)}`).digest('hex');
  const anonymous=createHmac('sha256',store.salt).update('legacy-browser-cookie').digest('hex');
  store.db.exec(`CREATE TABLE SiteVisitors(Visitor TEXT PRIMARY KEY,FirstDay TEXT,LastDay TEXT);
    CREATE TABLE SiteVisitorDays(Day TEXT,Visitor TEXT,Source TEXT);
    CREATE TABLE SiteEventDays(Day TEXT,Visitor TEXT,Event TEXT,Count INTEGER);`);
  for(const visitor of [known,anonymous]){
    store.db.prepare('INSERT INTO SiteVisitors VALUES(?,?,?)').run(visitor,'2026-11-30','2026-11-30');
    store.db.prepare('INSERT INTO SiteVisitorDays VALUES(?,?,?)').run('2026-11-30',visitor,'Direct');
    store.db.prepare('INSERT INTO SitePageDays VALUES(?,?,?,?)').run('2026-11-30',visitor,'home',4);
    store.db.prepare('INSERT INTO SiteTrafficHours VALUES(?,?,?,?)').run('2026-11-30',10,visitor,4);
    store.db.prepare('INSERT INTO SiteEventDays VALUES(?,?,?,?)').run('2026-11-30',visitor,'series_expanded',1);
  }
  return {known,anonymous};
}

test('one-time cleanup deletes only anonymous history from every legacy table and preserves health and account totals',()=>{
  const league=directoryFixture(),store=new SiteAnalyticsStore(':memory:',{now:()=>new Date('2026-12-01T18:00:00Z')});
  try{
    const {known,anonymous}=legacyHistory(store);
    store.recordViewer(steam(99)); // Registered by the new collector before a directory entry is available.
    store.recordApi(503,500,{method:'GET',route:'/api/matches/:matchId'});
    const before=store.report(7,true,analyticsPlayerDirectory(league));
    const result=store.removeAnonymousHistory(analyticsPlayerDirectory(league));
    assert.equal(result.removed,5);assert.equal(result.alreadyClean,false);
    for(const table of ['SiteVisitors','SiteVisitorDays','SitePageDays','SiteTrafficHours','SiteEventDays']){
      assert.equal(result.removedByTable[table],1);
      assert.equal(store.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE Visitor=?`).get(anonymous).n,0);
      assert.equal(store.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE Visitor=?`).get(known).n,1);
    }
    const after=store.report(7,true,analyticsPlayerDirectory(league));
    assert.deepEqual(after.viewers,before.viewers);assert.deepEqual(after.health,before.health);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM SitePageDays').get().n,2,'Keep newly registered authenticated viewers too');
    assert.deepEqual(store.removeAnonymousHistory([]),{alreadyClean:true,removed:0});
    store.recordViewer(steam(2));
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM SitePageDays').get().n,3);
    const accounts=store.db.prepare('SELECT Visitor FROM SiteViewerAccounts').all();
    assert.ok(accounts.length>0);assert.ok(!JSON.stringify(accounts).includes(steam(1)));
  }finally{store.close();league.close();}
});

test('failed anonymous cleanup rolls back deletions, account registrations and completion marker together',()=>{
  const league=directoryFixture(),store=new SiteAnalyticsStore(':memory:',{now:()=>new Date('2026-12-01T18:00:00Z')});
  try{
    legacyHistory(store);
    const tables=['SiteVisitors','SiteVisitorDays','SitePageDays','SiteTrafficHours','SiteEventDays','SiteViewerAccounts','SiteMetadata'];
    const snapshot=()=>tables.map(table=>store.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    const before=snapshot();
    store.db.exec("CREATE TRIGGER prevent_cleanup BEFORE DELETE ON SiteTrafficHours BEGIN SELECT RAISE(ABORT,'cleanup blocked'); END");
    assert.throws(()=>store.removeAnonymousHistory(analyticsPlayerDirectory(league)),/cleanup blocked/);
    assert.deepEqual(snapshot(),before);assert.equal(store.anonymousHistoryRemoved,false);
    store.db.exec('DROP TRIGGER prevent_cleanup');
    assert.equal(store.removeAnonymousHistory(analyticsPlayerDirectory(league)).removed,5);
  }finally{store.close();league.close();}
});

test('startup cleans an existing analytics database even when new collection is disabled',()=>{
  const league=directoryFixture(),store=new SiteAnalyticsStore(':memory:',{now:()=>new Date('2026-12-01T18:00:00Z')});
  try{
    legacyHistory(store);let called=0;
    const record=action=>{called++;action(store);};
    initializeSiteAnalytics(league,{enabled:()=>false,exists:()=>false,record});assert.equal(called,0);
    initializeSiteAnalytics(league,{enabled:()=>false,exists:()=>true,record});assert.equal(called,1);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM SitePageDays').get().n,1);
    assert.ok(store.db.prepare("SELECT Value FROM SiteMetadata WHERE Key='anonymousHistoryRemovedAt'").get());
  }finally{store.close();league.close();}
});

test('named viewing activity resolves existing hashes, combines browsers and respects New York days and hourly activity',()=>{
  const league=directoryFixture();let now=new Date('2026-11-12T15:00:00Z');
  const store=new SiteAnalyticsStore(':memory:',{now:()=>now});
  try {
    const directory=analyticsPlayerDirectory(league);
    assert.deepEqual(directory,[{playerId:'1',name:'League Alpha'},{playerId:'2',name:'Steam Beta'},{playerId:'3',name:'12345'}]);
    const legacy=createHmac('sha256',store.salt).update(`player:${steam(1)}`).digest('hex');
    store.db.prepare('INSERT INTO SitePageDays VALUES(?,?,?,?)').run('2026-11-12',legacy,'home',1);
    store.db.prepare('INSERT INTO SitePageDays VALUES(?,?,?,?)').run('2026-11-12','legacy-anonymous','match',4300);
    store.recordViewer(steam(2));store.recordViewer(steam(2));
    now=new Date('2026-11-13T15:00:00Z');
    store.recordViewer(steam(1));
    now=new Date('2026-11-13T18:00:00Z');
    store.recordViewer(steam(1));store.recordViewer(steam(3));
    store.recordViewer(null);
    const week=store.report(7,true,directory),today=store.report(1,true,directory);
    assert.equal(week.summary,undefined,'General visitor totals are retired');
    assert.deepEqual(week.viewers.map(row=>[row.name,row.activeDays,row.pageViews,row.lastSeen]),[
      ['League Alpha',2,3,'2026-11-13'],['Steam Beta',1,2,'2026-11-12'],['12345',1,1,'2026-11-13'],
    ]);
    assert.deepEqual(week.viewers[0].activity,[0,0,0,0,0,1,2]);
    assert.equal(today.viewers.length,2,'Only signed-in page views are recorded');
    const alpha=today.viewers.find(row=>row.playerId==='1');
    assert.equal(alpha.activity.length,24);assert.equal(alpha.activity[10],1);assert.equal(alpha.activity[13],1);
    assert.equal(alpha.activity.reduce((a,b)=>a+b,0),2);
    assert.deepEqual(store.report(7).viewers,[],'A report without the private directory exposes no names');
    assert.ok(!JSON.stringify(week).includes(steam(1)),'The response does not expose Steam IDs or hash keys');
    assert.ok(store.db.prepare('SELECT Visitor FROM SitePageDays').all().every(row=>!JSON.stringify(week).includes(row.Visitor)));
    now=new Date('2027-02-15T18:00:00Z');
    assert.deepEqual(store.report(30,true,directory).viewers,[],'The directory cannot resurrect expired viewing records');
  }finally{store.close();league.close();}
});

test('named viewing reports remain restricted to site managers and never run for unauthorized requests',async()=>{
  const store=new SiteAnalyticsStore(':memory:');let reports=0;
  store.recordViewer(steam(1));
  const app=express();
  app.use((req,res,next)=>{
    const role=req.get('x-test-role');req.isAuthenticated=()=>!!role;
    req.user=role?{id:steam(role==='manager'?49219700:1),isSiteManager:role!=='manager'}:null;
    req.admin=role==='admin'?{AdminPlayerId:1,HeadAdmin:1}:null;next();
  });
  app.use('/api/site-management',createSiteManagementRouter({report:days=>{reports++;return store.report(days,true,[{playerId:'1',name:'Private viewer'}]);}}));
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const url=`http://127.0.0.1:${server.address().port}/api/site-management/analytics`;
  try {
    assert.equal((await fetch(url)).status,401);
    for(const role of ['player','admin'])assert.equal((await fetch(url,{headers:{'x-test-role':role}})).status,403);
    assert.equal(reports,0);
    const response=await fetch(url,{headers:{'x-test-role':'manager'}});
    assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/private, no-store/);
    const report=await response.json();assert.equal(report.viewers[0].name,'Private viewer');assert.equal(reports,1);
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close();}
});
