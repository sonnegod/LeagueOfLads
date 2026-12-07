import 'dotenv/config';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import db from '../../database.js';
import {runResultsWorkerCycle} from '../../config/matchResultsWorker.js';
import {ensureMatchResultsSchema} from '../../config/matchResultsSchema.js';
import {ScheduleStore} from '../../betting/scheduleStore.js';

ensureMatchResultsSchema(db.db);
new ScheduleStore(db.db);
const args=process.argv.slice(2);
if(args.some(arg=>!['--once','--init-only'].includes(arg)))throw new Error('Usage: node scripts/league/resultsWorker.js [--once|--init-only]');
let stopped=false,timer;
const stop=()=>{stopped=true;clearTimeout(timer);};
process.once('SIGINT',stop);process.once('SIGTERM',stop);
async function tick() {
  const nextCheck=await runResultsWorkerCycle(db.db,{refresh:async()=>{
    // The betting worker consumes the durable analytics/settlement rebuild request.
    const code=await new Promise(resolve=>{const child=spawn(process.execPath,[fileURLToPath(new URL('../betting/run.js',import.meta.url)),'--pending'],{windowsHide:true,stdio:'inherit'});
      child.once('error',()=>resolve(1));child.once('close',resolve);});
    if(code!==0)throw new Error('Derived analytics/betting refresh deferred or failed; pending work is retained');
  }});
  if(!stopped&&!args.includes('--once'))timer=setTimeout(tick,nextCheck);
  else db.db.close();
}
if(args.includes('--init-only')){console.log('Match results tables are ready. Enable automatic imports under Admin → League → Match.');db.db.close();}
else{console.log('League results worker started.');await tick();}
