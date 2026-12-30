import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {engineFixture} from './helpers/bettingFixture.js';
import {ScheduleStore} from '../betting/scheduleStore.js';
import {createRefreshQueue,markBettingDirty} from '../betting/refreshQueue.js';
import {pollSchedules} from '../discordbot/schedulePoller.js';
import {parseScheduleMessage} from '../betting/scheduleParser.js';
import {runBetting} from '../betting/engine.js';
import {WORKER_BUSY_EXIT_CODE} from '../betting/workerLock.js';

const instant=new Date('2026-10-13T12:00:00.000Z');
const season={SeasonId:1,CreatedAt:'2026-10-01T00:00:00.000Z'};
const state=f=>f.league.prepare('SELECT * FROM BettingRefreshState WHERE Id=1').get();
function queueFixture() {
  const f=engineFixture(),timers=new Map(),children=[];let time=instant.getTime();
  const queue=createRefreshQueue({db:f.league,now:()=>new Date(time),maxFailures:3,
    setTimer(fn,delay){const timer={fn,delay,unref(){}};timers.set(timer,timer);return timer;},clearTimer(timer){timers.delete(timer);},
    launch(){const child=new EventEmitter();child.revision=state(f).RequestedRevision;children.push(child);return child;}});
  const fire=()=>{assert.equal(timers.size,1);const timer=[...timers.values()][0];timers.delete(timer);time+=timer.delay;timer.fn();return children.at(-1);};
  const complete=child=>{f.league.prepare('UPDATE BettingRefreshState SET CompletedRevision=? WHERE Id=1').run(child.revision);child.emit('close',0);};
  return {...f,queue,timers,children,fire,complete,close(){queue.dispose();f.close();}};
}

test('refreshes debounce, serialize newer revisions and resume durable pending work after restart',()=>{
  const f=queueFixture();try {
    f.queue.request();f.queue.request();assert.equal(f.timers.size,1);assert.equal(state(f).RequestedRevision,2);
    const first=f.fire();assert.equal(first.revision,2);f.queue.request();assert.equal(f.timers.size,0);assert.equal(f.children.length,1);
    f.complete(first);assert.equal(f.timers.size,1);assert.equal(state(f).CompletedRevision,2);
    const second=f.fire();assert.equal(second.revision,3);f.complete(second);assert.equal(f.timers.size,0);
    markBettingDirty(f.league,instant);f.queue.resume();assert.equal(f.timers.size,1);f.complete(f.fire());
    assert.equal(state(f).RequestedRevision,state(f).CompletedRevision);
  }finally{f.close();}
});

test('failed children retry with backoff once per process result, keep quotes held, and expose exhaustion without exception text',()=>{
  const f=queueFixture();try {
    f.queue.request();const child=f.fire();child.emit('error',new Error('PRIVATE token or source detail'));child.emit('close',1);
    assert.equal(state(f).ConsecutiveFailures,1);assert.equal([...f.timers.values()][0].delay,5000);
    assert.ok(state(f).RequestedRevision>state(f).CompletedRevision);assert.equal(state(f).LastErrorCode,'refresh_failed');
    f.fire().emit('close',1);assert.equal([...f.timers.values()][0].delay,10000);
    f.fire().emit('close',1);assert.equal(f.timers.size,0);assert.equal(state(f).LastErrorCode,'refresh_retry_exhausted');
    assert.equal(state(f).ConsecutiveFailures,3);assert.equal(JSON.stringify(state(f)).includes('PRIVATE'),false);
    f.queue.request();assert.equal(state(f).LastErrorCode,null);f.complete(f.fire());assert.equal(state(f).ConsecutiveFailures,0);
  }finally{f.close();}
});

test('Analytics rebuild requirements survive lightweight requests, restarts and failed attempts until their revision completes',()=>{
  const f=queueFixture();try {
    markBettingDirty(f.league,instant,{refreshAnalytics:true});
    assert.equal(state(f).AnalyticsRequestedRevision,1);
    f.queue.request();assert.equal(state(f).RequestedRevision,2);assert.equal(state(f).AnalyticsRequestedRevision,1);
    f.fire().emit('close',1);assert.equal(state(f).CompletedRevision,0);assert.equal(state(f).AnalyticsRequestedRevision,1);
    new ScheduleStore(f.league);assert.equal(state(f).AnalyticsRequestedRevision,1);
    markBettingDirty(f.league,instant,{refreshAnalytics:true});assert.equal(state(f).AnalyticsRequestedRevision,3);
    const before=state(f);
    assert.throws(()=>f.league.transaction(()=>{markBettingDirty(f.league,instant,{refreshAnalytics:true});throw new Error('correction failed');})(),/correction failed/);
    assert.deepEqual(state(f),before);
    f.complete(f.fire());assert.equal(state(f).CompletedRevision,3);assert.equal(state(f).AnalyticsRequestedRevision,3);
    f.queue.request();assert.equal(state(f).RequestedRevision,4);assert.equal(state(f).AnalyticsRequestedRevision,3);
    f.complete(f.fire());assert.equal(state(f).CompletedRevision,4);
  }finally{f.close();}
});

test('competing workers defer without exhausting automatic retries and newer pending revisions remain queued',()=>{
  const f=queueFixture();try {
    f.queue.request();
    for(let i=0;i<8;i++) {
      f.fire().emit('close',WORKER_BUSY_EXIT_CODE);
      assert.equal(state(f).ConsecutiveFailures,0);assert.equal(state(f).LastErrorCode,null);
      assert.equal([...f.timers.values()][0].delay,30000);
      assert.ok(state(f).RequestedRevision>state(f).CompletedRevision);
    }
    markBettingDirty(f.league,instant);f.complete(f.fire());assert.equal(f.timers.size,0);
    assert.equal(state(f).RequestedRevision,state(f).CompletedRevision);
  }finally{f.close();}
});

function message(id,content='1011111 vs 1022222 Saturday 9est',extra={}) {
  return {id:String(id),content,createdAt:new Date(instant),editedAt:null,author:{bot:false},mentions:{roles:new Map()},...extra};
}
function pollFixture(messages) {
  const f=engineFixture(),posts=new Map(messages.map(m=>[m.id,m])),errors=new Map(),calls=[];
  const store=new ScheduleStore(f.league,{changed:()=>markBettingDirty(f.league,instant)});
  const channel={messages:{async fetch(options){calls.push(options);
    if(typeof options==='string') {if(errors.has(options))throw errors.get(options);if(!posts.has(options))throw {code:10008};return posts.get(options);}
    return new Map([...posts.values()].filter(m=>!options.before||BigInt(m.id)<BigInt(options.before))
      .sort((a,b)=>BigInt(a.id)>BigInt(b.id)?-1:1).slice(0,options.limit).map(m=>[m.id,m]));
  }}};
  const poll=options=>pollSchedules({store,channel,channelId:'99',season,now:()=>new Date(instant),...options});
  return {...f,store,posts,errors,calls,channel,poll};
}

test('review posts save readable Discord role names and refresh them without changing parsing or betting inputs',async()=>{
  const content="**<@&111111111111111111>** vs **<@&222222222222222222>** Sunday 8pm EST\nKeep the original text.";
  const roles=new Map([['111111111111111111',{name:"Sock's Warriors"}],['222222222222222222',{name:'Initiative'}]]);
  const f=pollFixture([message(100,content,{mentions:{roles}})]);try {
    await f.poll();
    const read=()=>f.league.prepare("SELECT * FROM ScheduleMessages WHERE MessageId='100'").get();
    const original=read(),revision=state(f).RequestedRevision;
    assert.equal(original.Content,content);
    assert.equal(original.DisplayContent,"**@Sock's Warriors** vs **@Initiative** Sunday 8pm EST\nKeep the original text.");
    assert.equal(original.IssueCode,'unresolved_team_role');
    // Existing review rows get populated even when the same parse error returns.
    f.league.exec('UPDATE ScheduleMessages SET DisplayContent=NULL');
    assert.equal((await f.poll()).changed,0);assert.equal(read().DisplayContent,original.DisplayContent);
    roles.get('111111111111111111').name="Sock's renamed team";
    assert.equal((await f.poll()).changed,0);
    assert.match(read().DisplayContent,/\*\*@Sock's renamed team\*\*/);
    roles.delete('222222222222222222');
    await f.poll();assert.ok(read().DisplayContent.includes('<@&222222222222222222>'));
    assert.equal(read().ContentHash,original.ContentHash);assert.equal(read().ParserVersion,original.ParserVersion);
    assert.equal(read().IssueCode,original.IssueCode);assert.equal(state(f).RequestedRevision,revision);
    assert.equal(f.store.list(1).length,0);
  }finally{f.close();}
});

test('display migration and role-name updates preserve resolved posts and admin fixture corrections',async()=>{
  const roles=new Map([['111111111111111111',{name:'A'}],['222222222222222222',{name:'B'}]]);
  const f=pollFixture([message(100,'<@&111111111111111111> vs <@&222222222222222222> Saturday 9est',{mentions:{roles}})]);try {
    await f.poll();const original=f.league.prepare("SELECT * FROM ScheduleMessages WHERE MessageId='100'").get();
    const event=f.store.get(original.EventId),start='2026-10-18T02:00:00.000Z';
    f.store.save(1,{eventId:event.EventId,revision:event.Revision,team1Key:11,team2Key:12,stage:'regular',bestOf:2,scheduledStartUtc:start},'admin',instant);
    f.league.exec("UPDATE ScheduleMessages SET ParseStatus='resolved';ALTER TABLE ScheduleMessages DROP COLUMN DisplayContent;");
    new ScheduleStore(f.league);new ScheduleStore(f.league);
    assert.equal(f.league.prepare('SELECT DisplayContent FROM ScheduleMessages').get().DisplayContent,null);
    roles.get('111111111111111111').name='Renamed role';
    const revision=state(f).RequestedRevision;
    assert.equal((await f.poll()).changed,0);
    const saved=f.league.prepare('SELECT * FROM ScheduleMessages').get();
    assert.equal(saved.DisplayContent,'@Renamed role vs @B Saturday 9est');
    assert.equal(saved.Content,original.Content);assert.equal(saved.ContentHash,original.ContentHash);
    assert.equal(saved.ParseStatus,'resolved');assert.equal(saved.EventId,original.EventId);
    assert.equal(f.store.get(event.EventId).ScheduledStartUtc,start);assert.equal(state(f).RequestedRevision,revision);
    assert.equal(f.store.ingest({messageId:'100',content:'wrong season'},2,instant).issue,'belongs_to_another_season');
    assert.equal(f.league.prepare('SELECT DisplayContent FROM ScheduleMessages').get().DisplayContent,saved.DisplayContent);
  }finally{f.close();}
});

test('Discord catch-up cannot jump a history gap and handles snowflake digit boundaries and posts arriving during backfill',async()=>{
  const f=pollFixture([98,99,100,101,102].map(id=>message(id)));try {
    assert.equal((await f.poll({maxPages:1,pageSize:2})).catchupComplete,false);
    let cursor=f.league.prepare('SELECT * FROM DiscordScheduleCursors').get();assert.equal(cursor.LastMessageId,null);assert.equal(cursor.NewestBoundary,'102');assert.equal(cursor.BackfillBefore,'101');
    f.posts.set('103',message(103));await f.poll({maxPages:1,pageSize:2});
    assert.equal((await f.poll({maxPages:1,pageSize:2})).catchupComplete,true);
    assert.equal(f.league.prepare('SELECT LastMessageId FROM DiscordScheduleCursors').get().LastMessageId,'102');assert.equal(f.store.list(1).length,5);
    await f.poll({maxPages:1,pageSize:2});assert.equal(f.store.list(1).length,6);
    assert.equal(f.league.prepare('SELECT LastMessageId FROM DiscordScheduleCursors').get().LastMessageId,'103');
    const revision=state(f).RequestedRevision;assert.equal((await f.poll({maxPages:1,pageSize:2})).changed,0);assert.equal(state(f).RequestedRevision,revision);
  }finally{f.close();}
});

test('deleted unresolved posts leave review and reconciliation without creating fixtures or dirtying quotes',async()=>{
  const f=pollFixture([message(100,'1011111 vs 9999999 Saturday 9est')]);try {
    await f.poll();
    const read=()=>f.league.prepare("SELECT * FROM ScheduleMessages WHERE MessageId='100'").get();
    assert.equal(read().ParseStatus,'needs_review');assert.equal(read().EventId,null);
    const revision=state(f).RequestedRevision;
    f.posts.delete('100');await f.poll({maxPages:0});
    const deleted=read();assert.equal(deleted.ParseStatus,'deleted');assert.equal(deleted.Deleted,1);
    assert.equal(deleted.IssueCode,'message_deleted');assert.equal(deleted.EventId,null);
    assert.equal(f.store.list(1).length,0);assert.equal(state(f).RequestedRevision,revision);
    f.calls.length=0;await f.poll({maxPages:0});assert.deepEqual(f.calls,[]);
    // Old deployments stored deleted messages as needs_review. Startup removes
    // those from the queue too, without losing their persisted message identity.
    f.league.exec("UPDATE ScheduleMessages SET ParseStatus='needs_review' WHERE MessageId='100'");
    new ScheduleStore(f.league);new ScheduleStore(f.league);
    assert.deepEqual(read(),deleted);
  }finally{f.close();}
});

test('admin-dismissed review entries are skipped during reconciliation and stay ignored during channel catch-up',async()=>{
  const f=pollFixture([message(100,'1011111 vs 9999999 Saturday 9est')]);try{
    await f.poll();
    f.league.prepare("UPDATE ScheduleMessages SET ParseStatus='dismissed',DismissedAtUtc=? WHERE MessageId='100'").run(instant.toISOString());
    const revision=state(f).RequestedRevision;
    f.calls.length=0;await f.poll({maxPages:0});assert.deepEqual(f.calls,[]);
    f.posts.set('100',message(100,'1011111 vs 1022222 Sunday 8pm EST',{editedAt:new Date(instant.getTime()+1000)}));
    assert.equal((await f.poll()).changed,0);
    assert.equal(f.store.list(1).length,0);assert.equal(state(f).RequestedRevision,revision);
    const row=f.league.prepare("SELECT ParseStatus,DismissedAtUtc FROM ScheduleMessages WHERE MessageId='100'").get();
    assert.deepEqual(row,{ParseStatus:'dismissed',DismissedAtUtc:instant.toISOString()});
  }finally{f.close();}
});

test('tracked role-free edits enter review; permission failures cannot masquerade as deletions and real deletions dirty affected quotes',async()=>{
  const f=pollFixture([message(100),message(101)]);try {
    await f.poll();const original=f.league.prepare("SELECT EventId FROM ScheduleMessages WHERE MessageId='101'").get().EventId;
    f.posts.set('101',message(101,'Sunday 9pm',{editedAt:new Date('2026-10-13T13:00:00Z')}));
    await f.poll();assert.equal(f.store.get(original).Status,'needs_review');assert.equal(f.league.prepare("SELECT ParseStatus FROM ScheduleMessages WHERE MessageId='101'").get().ParseStatus,'needs_review');
    const revision=state(f).RequestedRevision;await f.poll();assert.equal(state(f).RequestedRevision,revision);
    f.posts.delete('100');f.errors.set('100',{code:50013});
    await assert.rejects(f.poll(),error=>error.code===50013);assert.equal(f.league.prepare("SELECT Deleted FROM ScheduleMessages WHERE MessageId='100'").get().Deleted,0);
    assert.equal(f.league.prepare('SELECT COUNT(*) AS n FROM DiscordSchedulePollLocks').get().n,0);
    f.errors.delete('100');await f.poll();assert.equal(f.league.prepare("SELECT Deleted FROM ScheduleMessages WHERE MessageId='100'").get().Deleted,1);
    const deleted=f.league.prepare("SELECT ParseStatus,EventId FROM ScheduleMessages WHERE MessageId='100'").get();
    assert.equal(deleted.ParseStatus,'deleted');assert.equal(f.store.get(deleted.EventId).Status,'needs_review');
    assert.ok(state(f).RequestedRevision>revision);
    f.calls.length=0;
    const afterDeletion=state(f).RequestedRevision;await f.poll();assert.equal(state(f).RequestedRevision,afterDeletion);
    assert.equal(f.calls.includes('100'),false);
  }finally{f.close();}
});

test('Discord polling leases prevent overlapping runs and reject a lease lost during an awaited fetch',async()=>{
  const f=pollFixture([message(100)]);try {
    const original=f.channel.messages.fetch;let release,started;
    const ready=new Promise(resolve=>{started=resolve;});
    f.channel.messages.fetch=async options=>{started();await new Promise(resolve=>{release=resolve;});return original(options);};
    const first=f.poll();await ready;assert.equal((await f.poll()).skipped,'poll_in_progress');release();await first;
    f.channel.messages.fetch=async options=>{const result=await original(options);f.league.prepare("UPDATE DiscordSchedulePollLocks SET Owner='other-owner'").run();return result;};
    await assert.rejects(f.poll(),{code:'DISCORD_POLL_LEASE_LOST'});
    assert.equal(f.league.prepare('SELECT Owner FROM DiscordSchedulePollLocks').get().Owner,'other-owner');
  }finally{f.close();}
});

test('Discord defaults to the active stage, respects format overrides and preserves existing schedules',async()=>{
  const f=pollFixture([message(100)]);try {
    await f.poll();
    const event=id=>f.store.get(f.league.prepare('SELECT EventId FROM ScheduleMessages WHERE MessageId=?').get(String(id)).EventId);
    const group=event(100);
    f.league.exec(`UPDATE ScheduleMessages SET ParserVersion=7;
      CREATE TABLE LeagueStageBoundaries(LeagueId INTEGER,GroupEndMatchId INTEGER,TieBreakerEndMatchId INTEGER);
      INSERT INTO LeagueStageBoundaries VALUES(100,10,20);`);
    f.posts.set('101',message(101));
    f.posts.set('102',message(102,'1011111 vs 1022222 Monday 9est grand finals BO7'));
    f.posts.set('103',message(103,'1011111 vs 1022222 Tuesday 9est playoffs BO2'));
    await f.poll();
    assert.deepEqual(event(100),group);
    assert.deepEqual([event(101).Stage,event(101).BestOf],['playoff',3]);
    assert.deepEqual([event(102).Stage,event(102).BestOf],['playoff',7]);
    assert.equal(f.league.prepare("SELECT IssueCode FROM ScheduleMessages WHERE MessageId='103'").get().IssueCode,'invalid_series_format');
    f.posts.set('102',message(102,'1011111 vs 1022222 Monday 8est',{editedAt:new Date(+instant+30000)}));
    await f.poll();
    assert.equal(event(102).BestOf,7);
    assert.equal(event(102).Revision,2);
    assert.equal((await f.poll()).changed,0);
  }finally{f.close();}
});

test('Discord uses BO1 or the saved tiebreaker pool and recognizes the grand final in either team order',async()=>{
  const f=pollFixture([message(100),message(101,'1011111 vs 1022222 Sunday 9est BO3')]);try {
    f.league.exec(`CREATE TABLE LeagueStageBoundaries(LeagueId INTEGER,GroupEndMatchId INTEGER,TieBreakerEndMatchId INTEGER);
      INSERT INTO LeagueStageBoundaries VALUES(100,10,NULL);
      CREATE TABLE LeagueQualificationStages(LeagueId INTEGER,SnapshotJson TEXT);
      CREATE TABLE PlayoffBracket(LeagueId INTEGER,PlayoffStructure TEXT);`);
    await f.poll();
    const formats=()=>f.store.list(1).map(event=>[event.Stage,event.BestOf]);
    assert.deepEqual(formats(),[['tiebreaker',1],['tiebreaker',3]]);
    f.league.prepare('INSERT INTO LeagueQualificationStages VALUES(100,?)').run(JSON.stringify({
      pools:[{teams:[{TeamId:1011111},{TeamId:1022222}],bestOf:3}]}));
    f.posts.set('102',message(102,'1022222 vs 1011111 Monday 9est'));
    f.posts.set('103',message(103,'1011111 vs 1022222 Monday 10est BO1'));
    await f.poll();
    assert.deepEqual(formats().slice(-2),[['tiebreaker',3],['tiebreaker',1]]);
    f.league.exec('UPDATE LeagueStageBoundaries SET TieBreakerEndMatchId=20');
    f.league.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify({
      grandFinals:[{team1Id:1022222,team2Id:1011111,bestOf:9}]}));
    f.posts.set('104',message(104,'1011111 vs 1022222 Monday 11est'));
    await f.poll();
    assert.deepEqual(formats().at(-1),['playoff',9]);
  }finally{f.close();}
});

test('Discord ignores bots and old/unrelated posts; explicit BO3 tiebreakers keep their separate stage',async()=>{
  const f=pollFixture([message(100,'hello'),message(101,undefined,{author:{bot:true}}),message(102,undefined,{createdAt:new Date('2026-09-01T12:00:00Z')}),
    message(103,'1011111 vs 1022222 Saturday 9est tiebreaker BO3')]);try {
    await f.poll();assert.equal(f.store.list(1).length,1);assert.equal(f.store.list(1)[0].Stage,'tiebreaker');assert.equal(f.store.list(1)[0].BestOf,3);
    assert.equal(parseScheduleMessage({content:'1011111 vs 1022222 Saturday 9est playoff BO3',authoredAt:instant.toISOString()},f.store.teams(1)).stage,'playoff');
    assert.equal(f.league.prepare('SELECT COUNT(*) AS n FROM ScheduleMessages').get().n,1);
  }finally{f.close();}
});

test('Discord recovers a rejected role matchup with a time widget and uses the active playoff format',async()=>{
  const roles=new Map([['111111111111111111',{name:'Olive Garden'}],['222222222222222222',{name:'Initiative'}]]);
  const post=message(100,'<@&111111111111111111> Vs. <@&222222222222222222> <t:1798684200:s>',
    {createdAt:new Date('2026-12-29T18:00:00Z'),mentions:{roles}});
  const f=pollFixture([post,message(101,'<t:1798684200:s> <t:1798684200:R>')]);
  try {
    // Start with an unresolved post, then simulate its old parser error below the cursor.
    await f.poll();
    assert.equal(f.league.prepare('SELECT COUNT(*) AS n FROM ScheduleMessages').get().n,1);
    f.league.exec(`UPDATE ScheduleMessages SET IssueCode='unresolved_team_id',ParserVersion=8;
      UPDATE SeasonTeams SET TeamName='Olive Garden' WHERE TeamSubmissionId=11;
      UPDATE SeasonTeams SET TeamName='Initiative' WHERE TeamSubmissionId=12;
      CREATE TABLE LeagueStageBoundaries(LeagueId INTEGER,GroupEndMatchId INTEGER,TieBreakerEndMatchId INTEGER);
      INSERT INTO LeagueStageBoundaries VALUES(100,10,20);`);
    assert.equal((await f.poll({pageSize:1})).changed,1);
    const [event]=f.store.list(1);
    assert.equal(event.ScheduledStartUtc,'2026-12-31T02:30:00.000Z');
    assert.deepEqual([event.Team1Key,event.Team2Key,event.Stage,event.BestOf],[11,12,'playoff',3]);
    assert.equal((await f.poll()).changed,0);
    assert.equal(f.store.list(1).length,1);
  }finally{f.close();}
});

test('Discord reparses a previously rejected numeric timestamp after a parser update without creating duplicate fixtures',async()=>{
  const post=message(100,"1. **<@&111111111111111111>** vs **<@&222222222222222222>** Sunday, October 25th, 8pm EDT (10/25/2026 8:00 PM)",
    {mentions:{roles:new Map([['111111111111111111',{name:'A'}],['222222222222222222',{name:'B'}]])}});
  const f=pollFixture([post]);try {
    // Store the unchanged post, then recreate its pre-fix parser failure below
    // the Discord cursor to exercise reconciliation rather than new-post fetches.
    await f.poll();
    f.league.exec(`DELETE FROM ScheduleEventRevisions;DELETE FROM ScheduledEvents;
      UPDATE ScheduleMessages SET EventId=NULL,ParseStatus='needs_review',IssueCode='conflicting_times',ParserVersion=6;`);
    const result=await f.poll();assert.equal(result.changed,1);
    const row=f.league.prepare("SELECT * FROM ScheduleMessages WHERE MessageId='100'").get();
    assert.equal(row.ParseStatus,'parsed');assert.equal(row.IssueCode,null);
    const events=f.store.list(1);assert.equal(events.length,1);
    assert.equal(events[0].ScheduledStartUtc,'2026-10-26T00:00:00.000Z');
    assert.equal(row.EventId,events[0].EventId);
    assert.equal((await f.poll()).changed,0);assert.equal(f.store.list(1).length,1);
  }finally{f.close();}
});

test('role-tagged post with an unverifiable month uses its weekday, publishes markets and preserves admin corrections',async()=>{
  const postedAt=new Date('2026-10-20T12:00:00.000Z');
  const roles=new Map([['111111111111111111',{name:'6 OR 7'}],['222222222222222222',{name:"This Cowboy Wasn't Made For Modern Love"}]]);
  const f=pollFixture([message(100,'<@&111111111111111111> vs <@&222222222222222222> weds oc 21st 9 est',
    {createdAt:postedAt,mentions:{roles}})]);
  try {
    for(const [key,name] of [[11,'6 OR 7'],[12,"This Cowboy Wasn't Made For Modern Love"]]) {
      f.league.prepare('UPDATE SeasonTeams SET TeamName=? WHERE TeamSubmissionId=?').run(name,key);
      f.analytics.prepare('UPDATE TeamFacts SET TeamName=? WHERE TeamSubmissionId=?').run(name,key);
    }
    f.analytics.prepare('UPDATE AnalyticsRuns SET AsOfUtc=?').run(postedAt.toISOString());
    f.analytics.prepare('UPDATE SourceSnapshots SET LastSuccessAtUtc=?').run(postedAt.toISOString());
    const imported=await f.poll({now:()=>postedAt});assert.equal(imported.changed,1);
    const post=f.league.prepare("SELECT * FROM ScheduleMessages WHERE MessageId='100'").get();
    assert.equal(post.ParseStatus,'parsed');assert.equal(post.IssueCode,null);
    assert.ok(JSON.parse(post.AssumptionsJson).includes('Next weekday occurrence'));
    const event=f.store.get(post.EventId);
    assert.equal(event.ScheduledStartUtc,'2026-10-22T01:00:00.000Z');
    assert.equal(event.Team1Key,11);assert.equal(event.Team2Key,12);assert.equal(event.Stage,'regular');assert.equal(event.BestOf,2);
    assert.ok(state(f).RequestedRevision>state(f).CompletedRevision);
    runBetting({...f,now:postedAt,simulations:50});
    const markets=f.betting.prepare("SELECT MarketType FROM BettingMarkets WHERE EventId=? AND Status='open'").all(event.EventId);
    assert.ok(markets.some(m=>m.MarketType==='series_winner'));assert.ok(markets.some(m=>m.MarketType==='exact_score'));
    const revision=state(f).RequestedRevision;await f.poll({now:()=>postedAt});
    assert.equal(state(f).RequestedRevision,revision);assert.equal(f.store.list(1).length,1);
    const correctedStart='2026-10-23T01:00:00.000Z';
    f.store.save(1,{eventId:event.EventId,revision:event.Revision,team1Key:11,team2Key:12,stage:'regular',bestOf:2,
      scheduledStartUtc:correctedStart},'admin',postedAt);
    await f.poll({now:()=>postedAt});
    assert.equal(f.store.get(event.EventId).ScheduledStartUtc,correctedStart);
  }finally{f.close();}
});
