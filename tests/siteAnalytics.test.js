import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {SiteAnalyticsStore} from '../config/siteAnalyticsStore.js';
import {createSiteAnalyticsRouter} from '../routes/siteAnalyticsRoutes.js';
import {analyticsEnabled,excludedVisitor} from '../config/siteAnalytics.js';

const steam=id=>(76561197960265728n+BigInt(id)).toString();
const directory=[{playerId:'1',name:'Alpha'},{playerId:'2',name:'Beta'}];

test('viewer activity combines signed-in accounts without anonymous identities, page categories or event collection',()=>{
  const store=new SiteAnalyticsStore(':memory:',{now:()=>new Date('2026-12-01T18:00:00Z')});
  try{
    store.recordViewer(steam(1));store.recordViewer(steam(1));store.recordViewer(steam(2));
    for(const invalid of [null,undefined,'',42,'anonymous'])store.recordViewer(invalid);
    const report=store.report(7,true,directory);
    assert.deepEqual(report.viewers.map(row=>[row.name,row.pageViews]),[['Alpha',2],['Beta',1]]);
    for(const key of ['summary','daily','hourly','sources','pages','features','signups'])assert.equal(report[key],undefined);
    const saved=store.db.prepare('SELECT * FROM SitePageDays').all();
    assert.ok(saved.every(row=>row.Page==='viewer'));
    assert.ok(!JSON.stringify(saved).includes(steam(1)));assert.ok(!JSON.stringify(saved).includes(steam(2)));
    for(const table of ['SiteVisitors','SiteVisitorDays','SiteEventDays'])
      assert.equal(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(table),undefined);
  }finally{store.close();}
});

test('viewer hours follow New York days and combine both occurrences of the daylight-saving hour',()=>{
  let now=new Date('2026-11-01T05:15:00Z');
  const store=new SiteAnalyticsStore(':memory:',{now:()=>now});
  try{
    store.recordViewer(steam(1));now=new Date('2026-11-01T06:15:00Z');store.recordViewer(steam(1));
    const report=store.report(1,true,directory);
    assert.equal(report.viewers[0].activity.length,24);assert.equal(report.viewers[0].activity[1],2);
    now=new Date('2026-11-02T04:30:00Z');store.recordViewer(steam(1));
    assert.equal(store.report(1,true,directory).viewers[0].activity[23],1);
    now=new Date('2026-11-02T05:30:00Z');store.recordViewer(steam(1));
    assert.deepEqual(store.report(1,true,directory).period,{from:'2026-11-02',to:'2026-11-02'});
    assert.equal(store.report(1,true,directory).viewers[0].activity[0],1);
    assert.equal(store.report(7,true,directory).viewers[0].activeDays,2);
  }finally{store.close();}
});

test('API health keeps bounded status and latency aggregates without viewer identity',()=>{
  const store=new SiteAnalyticsStore(':memory:');
  try{
    for(let i=0;i<95;i++)store.recordApi(200,20);
    for(let i=0;i<5;i++)store.recordApi(503,1100,{method:'GET',route:'/api/matches/:matchId'});
    assert.equal(store.pendingApi.size,2);
    const report=store.report(1,true,directory);
    assert.equal(report.health.requests,100);assert.equal(report.health.apiErrorPercent,5);
    assert.equal(report.health.p95ResponseMs,25);
    assert.deepEqual(report.viewers,[]);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM SiteApiDays').get().n,2);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM SitePageDays').get().n,0);
    assert.equal(store.pendingApi.size,0);
  }finally{store.close();}
});

test('viewer and health retention also expires retired traffic tables without creating or rewriting them',()=>{
  let now=new Date('2026-06-01T15:00:00Z');
  const store=new SiteAnalyticsStore(':memory:',{now:()=>now});
  try{
    store.db.exec("CREATE TABLE SiteVisitors(Visitor TEXT,FirstDay TEXT,LastDay TEXT); CREATE TABLE SiteVisitorDays(Day TEXT,Visitor TEXT,Source TEXT); CREATE TABLE SiteEventDays(Day TEXT,Visitor TEXT,Event TEXT,Count INTEGER)");
    store.db.exec("INSERT INTO SiteVisitors VALUES('old','2026-06-01','2026-06-01'); INSERT INTO SiteVisitorDays VALUES('2026-06-01','old','Direct'); INSERT INTO SiteEventDays VALUES('2026-06-01','old','signup_started',1)");
    store.recordViewer(steam(1));store.recordApi(503,500,{method:'GET',route:'/api/matches/:matchId'});
    assert.equal(store.report(1,true,directory).health.requests,1);
    now=new Date('2026-09-01T15:00:00Z');store.recordViewer(steam(2));
    const report=store.report(30,true,directory);
    assert.deepEqual(report.viewers.map(row=>row.name),['Beta']);assert.equal(report.health.requests,0);
    for(const table of ['SiteVisitors','SiteVisitorDays','SiteEventDays','SiteApiDays','SiteApiErrorDays'])
      assert.equal(store.db.prepare('SELECT COUNT(*) n FROM '+table).get().n,0);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM SitePageDays').get().n,1);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM SiteTrafficHours').get().n,1);
  }finally{store.close();}
});

async function withRouter(run,{enabled=true}={}){
  const store=new SiteAnalyticsStore(':memory:',{now:()=>new Date('2026-12-01T18:00:00Z')});
  const app=express();app.use((req,res,next)=>{
    const role=req.get('x-test-role');req.isAuthenticated=()=>!!role&&role!=='object-only';
    req.user=role?{id:steam(role==='manager'?49219700:1)}:null;req.admin=role==='admin';next();
  });
  app.use('/api/site-analytics',createSiteAnalyticsRouter({enabled:()=>enabled,excluded:req=>excludedVisitor(req)||req.admin,
    record:player=>store.recordViewer(player),allowedOrigins:['https://www.leagueoflads.com']}));
  const server=app.listen(0,'127.0.0.1');await new Promise(done=>server.once('listening',done));
  const base='http://127.0.0.1:'+server.address().port+'/api/site-analytics';
  const request=(path,{role='player',method='GET',body,headers={}}={})=>fetch(base+path,{method,headers:{
    Origin:'https://www.leagueoflads.com','Content-Type':'application/json','User-Agent':'Test browser',
    ...(role?{'x-test-role':role}:{}),...headers},...(body===undefined?{}:{body:typeof body==='string'?body:JSON.stringify(body)})});
  try{await run({store,request});}finally{server.closeAllConnections();await new Promise(done=>server.close(done));store.close();}
}

test('viewer collection requires server-authenticated players and excludes guests, admins, bots and declined browsers',async()=>{
  await withRouter(async({store,request})=>{
    for(const role of [null,'object-only','admin','manager']){
      assert.equal((await(await request('/config',{role})).json()).enabled,false);
      assert.equal((await request('/view',{role,method:'POST',body:{}})).status,204);
    }
    for(const headers of [{DNT:'1'},{'Sec-GPC':'1'},{'User-Agent':'Googlebot'}])
      assert.equal((await request('/view',{method:'POST',body:{},headers})).status,204);
    assert.deepEqual(store.report(7,true,directory).viewers,[]);
    assert.equal((await(await request('/config')).json()).enabled,true);
    for(let i=0;i<2;i++){
      const response=await request('/view',{method:'POST',body:{},headers:{Cookie:'lads_visitor='+String(i).repeat(64)}});
      assert.equal(response.status,204);assert.equal(response.headers.get('set-cookie'),null);
    }
    assert.equal(store.report(7,true,directory).viewers[0].pageViews,2,'Cookies do not change the authenticated identity');
  });
});

test('viewer ingestion rejects extra identity, URL and event data, and ignores cached clients sending retired events',async()=>{
  await withRouter(async({store,request})=>{
    for(const body of [{playerId:steam(2)},{page:'/match/123'},{source:'Google'},{events:[{name:'page_view'}]},[]])
      assert.equal((await request('/view',{method:'POST',body})).status,400);
    assert.equal((await request('/view',{method:'POST',body:{},headers:{Origin:'https://other.example'}})).status,403);
    assert.equal((await request('/view',{method:'POST',body:{},headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
    assert.equal((await request('/view',{method:'POST',body:'{'})).status,400);
    assert.equal((await request('/view',{method:'POST',body:{text:'x'.repeat(9000)}})).status,413);
    assert.equal((await request('/events',{method:'POST',body:{events:[{name:'signup_started'},{name:'page_view',page:'match',source:'Direct'}]}})).status,204);
    assert.deepEqual(store.report(7,true,directory).viewers,[]);
    const cleared=await request('/events',{method:'DELETE'});
    assert.equal(cleared.status,204);assert.match(cleared.headers.get('set-cookie'),/lads_visitor=;/);
  });
});

test('viewer activity rate limits remain bounded and collection can be disabled',async()=>{
  await withRouter(async({store,request})=>{
    for(let i=0;i<120;i++)assert.equal((await request('/view',{method:'POST',body:{}})).status,204);
    assert.equal((await request('/view',{method:'POST',body:{}})).status,429);
    assert.equal(store.report(7,true,directory).viewers[0].pageViews,120);
  });
  await withRouter(async({store,request})=>{
    assert.equal((await(await request('/config')).json()).enabled,false);
    assert.equal((await request('/view',{method:'POST',body:{}})).status,204);
    assert.deepEqual(store.report(7,true,directory).viewers,[]);
  },{enabled:false});
});

test('production collection honors explicit environment overrides',()=>{
  const environment=process.env.ENVIRONMENT,enabled=process.env.SITE_ANALYTICS_ENABLED;
  try{
    process.env.ENVIRONMENT='PROD';delete process.env.SITE_ANALYTICS_ENABLED;assert.equal(analyticsEnabled(),true);
    process.env.SITE_ANALYTICS_ENABLED='false';assert.equal(analyticsEnabled(),false);
    process.env.ENVIRONMENT='DEV';delete process.env.SITE_ANALYTICS_ENABLED;assert.equal(analyticsEnabled(),false);
    process.env.SITE_ANALYTICS_ENABLED='true';assert.equal(analyticsEnabled(),true);
  }finally{
    if(environment===undefined)delete process.env.ENVIRONMENT;else process.env.ENVIRONMENT=environment;
    if(enabled===undefined)delete process.env.SITE_ANALYTICS_ENABLED;else process.env.SITE_ANALYTICS_ENABLED=enabled;
  }
});
