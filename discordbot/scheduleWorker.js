import 'dotenv/config';
import Database from 'better-sqlite3';
import {Client,Events,GatewayIntentBits,Options,Partials} from 'discord.js';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {analyticsPaths} from '../analytics/config.js';
import {ScheduleStore} from '../betting/scheduleStore.js';
import {markBettingDirty} from '../betting/refreshQueue.js';
import {WORKER_BUSY_EXIT_CODE} from '../betting/workerLock.js';
import {pollSchedules} from './schedulePoller.js';
import {createRosterRequestNotifier} from './rosterRequestNotifications.js';

// Long-running replacement for the per-minute discordRun.sh cron job. It logs in
// once, polls the scheduling channel and sends queued roster request notices.
const channelId=process.env.DISCORD_SCHEDULE_CHANNEL_ID||'626493827544514580';
const POLL_MS=Math.max(30_000,Number(process.env.DISCORD_POLL_INTERVAL_MS)||120_000);
const ACTIVITY_DEBOUNCE_MS=5_000;
const POLL_TIMEOUT_MS=5*60_000;
// After an unfinished refresh (crash or OOM kill), wait before relaunching the
// heavy analytics rebuild instead of retrying it on every poll.
const FAILED_REFRESH_RETRY_MS=30*60_000;
const runScript=fileURLToPath(new URL('../scripts/betting/run.js',import.meta.url));

if(!process.env.DISCORD_TOKEN){console.error('Discord token is missing (DISCORD_TOKEN)');process.exit(1);}
const db=new Database(analyticsPaths().league,{fileMustExist:true});db.pragma('busy_timeout=5000');
const store=new ScheduleStore(db,{changed:()=>markBettingDirty(db)});
const activeSeason=db.prepare("SELECT SeasonId,CreatedAt FROM LeagueSeasons WHERE Status IN ('signup_closed','active') ORDER BY SeasonId DESC LIMIT 1");
const refreshState=db.prepare('SELECT RequestedRevision,CompletedRevision,LastAttemptAtUtc,LastCompletedAtUtc FROM BettingRefreshState WHERE Id=1');

const client=new Client({
  intents:[GatewayIntentBits.Guilds,GatewayIntentBits.GuildMessages,GatewayIntentBits.MessageContent],
  partials:[Partials.Message], // Edits/deletes of older, uncached posts still wake a poll.
  // Polls fetch what they need; caching every message would grow memory over weeks.
  makeCache:Options.cacheWithLimits({...Options.DefaultMakeCacheSettings,MessageManager:0}),
});
const notifyRosterRequests=createRosterRequestNotifier({db,client,channelId:process.env.DISCORD_ROSTER_REQUEST_CHANNEL_ID});

let stopping=false,polling=false,pollAgain=false,timer=null,refreshChild=null,lastIdle=false;
const log=(...args)=>console.log(new Date().toISOString(),...args);
const logError=(...args)=>console.error(new Date().toISOString(),...args);
const withTimeout=(promise,ms)=>{let t;return Promise.race([promise,new Promise((_,reject)=>{t=setTimeout(()=>
  reject(Object.assign(new Error('Scheduling poll timed out'),{code:'DISCORD_POLL_TIMEOUT'})),ms);})]).finally(()=>clearTimeout(t));};

function schedule(delay) {
  if(stopping)return;clearTimeout(timer);timer=setTimeout(poll,delay);
}

async function poll() {
  timer=null;if(stopping)return;
  polling=true;pollAgain=false;
  try {
    const season=activeSeason.get();
    if(!season){if(!lastIdle)log('No season is accepting schedules.');lastIdle=true;}
    else {
      lastIdle=false;
      try{await withTimeout(notifyRosterRequests(),POLL_TIMEOUT_MS);}
      catch(error){logError('Roster request notices failed:',error.code||'discord_send_failed');}
      const channel=await client.channels.fetch(channelId);
      if(!channel?.messages)throw Object.assign(new Error('Scheduling channel is unavailable'),{code:'DISCORD_CHANNEL_UNAVAILABLE'});
      // A timed-out poll keeps its lease until it settles or expires; later polls report poll_in_progress.
      const result=await withTimeout(pollSchedules({store,channel,channelId,season}),POLL_TIMEOUT_MS);
      if(result.changed||result.skipped)log(JSON.stringify(result));
    }
  }catch(error){logError('Scheduling load failed:',error.code||error.message||'discord_poll_failed');}
  finally{polling=false;}
  if(stopping)return finishShutdown();
  maybeRefresh();
  schedule(pollAgain?ACTIVITY_DEBOUNCE_MS:POLL_MS);
}

// A partial import or failed earlier refresh (nightly, API, results worker) must
// not depend on seeing another new Discord post, so pending work is checked every poll.
function maybeRefresh() {
  if(refreshChild)return;
  let state;
  try{state=refreshState.get();}catch(error){logError('Betting refresh state unavailable:',error.message);return;}
  if(!(state?.RequestedRevision>state?.CompletedRevision))return;
  const unfinished=state.LastAttemptAtUtc&&(!state.LastCompletedAtUtc||state.LastAttemptAtUtc>state.LastCompletedAtUtc);
  if(unfinished&&Date.now()-Date.parse(state.LastAttemptAtUtc)<FAILED_REFRESH_RETRY_MS)return;
  log('Starting pending betting refresh.');
  const child=spawn(process.execPath,[runScript,'--pending'],{windowsHide:true,stdio:'inherit'});refreshChild=child;
  let settled=false;
  const done=code=>{
    if(settled)return;settled=true;refreshChild=null;
    if(code!==0&&code!==WORKER_BUSY_EXIT_CODE)logError(`Betting refresh exited with ${code}; pending work is retained.`);
  };
  child.once('error',()=>done(1));child.once('close',(code,signal)=>done(signal||code));
}

function onActivity(message) {
  if(stopping||message?.channelId!==channelId||message.author?.bot)return;
  if(polling)pollAgain=true;else schedule(ACTIVITY_DEBOUNCE_MS);
}
client.on(Events.MessageCreate,onActivity);
client.on(Events.MessageUpdate,(_previous,message)=>onActivity(message));
client.on(Events.MessageDelete,onActivity);
client.on(Events.Error,error=>logError('Discord client error:',error.message));
client.once(Events.ClientReady,ready=>{log(`Discord schedule worker logged in as ${ready.user.tag}; polling every ${POLL_MS/1000}s.`);schedule(0);});
process.on('unhandledRejection',error=>logError('Unhandled rejection:',error?.message||error));

let exiting=false;
function finishShutdown() {
  if(exiting)return;exiting=true;
  try{client.destroy();}catch{}
  try{db.close();}catch{}
  process.exit(0);
}
function shutdown() {
  if(stopping)return;stopping=true;clearTimeout(timer);
  // Let an in-flight poll release its channel lease; give up after ten seconds.
  if(polling)setTimeout(finishShutdown,10_000).unref();else finishShutdown();
}
process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);

try{await client.login(process.env.DISCORD_TOKEN);}
catch(error){logError('Discord login failed:',error.code||error.message);try{db.close();}catch{}process.exit(1);}
