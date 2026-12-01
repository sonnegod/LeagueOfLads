import 'dotenv/config';
import Database from 'better-sqlite3';
import { resolve } from 'node:path';
import { analyticsPaths } from '../../analytics/config.js';
import { bettingDatabasePath } from '../../betting/localTestPolicy.js';
import { acquireWorkerLock } from '../../betting/workerLock.js';
import { planBettingHistory, bettingHistorySummary, pruneBettingHistory } from '../../betting/historyRetention.js';

let path = bettingDatabasePath(analyticsPaths().league), apply = false, vacuum = false;
let db, owner;
const size = () => ({ allocatedBytes: db.pragma('page_size', { simple: true }) * db.pragma('page_count', { simple: true }),
  reusableBytes: db.pragma('page_size', { simple: true }) * db.pragma('freelist_count', { simple: true }) });
try {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply') apply = true;
    else if (args[i] === '--vacuum') vacuum = true;
    else if (args[i] === '--db' && args[i + 1]) path = resolve(args[++i]);
    else if (args[i] === '--help') {
      console.log('Usage: node scripts/betting/pruneHistory.js [--db path] [--apply [--vacuum]]');
      process.exit(0);
    } else throw new Error('Unknown or incomplete argument');
  }
  if (vacuum && !apply) throw new Error('--vacuum requires --apply');
  db = new Database(path, { readonly: !apply, fileMustExist: true });
  db.pragma('busy_timeout=5000');
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all());
  if (!['BettingMarkets', 'BettingForecasts', 'BettingInputSnapshots', 'BettingWallets', 'BettingLedger', 'BettingWorkerLock'].every(table => tables.has(table))) {
    throw new Error('Target is not an initialized Betting database');
  }
  if (tables.has('BettingPreviewMetadata')) throw new Error('Historical previews cannot be used as a live betting database');
  const before = size();
  if (!apply) console.log(JSON.stringify({ dryRun: true, ...bettingHistorySummary(planBettingHistory(db)), ...before }, null, 2));
  else {
    owner = acquireWorkerLock(db);
    if (!owner) throw new Error('Another betting worker is running; retry after it finishes');
    const result = pruneBettingHistory({ db }, owner);
    if (vacuum) {
      db.exec('VACUUM');
      db.pragma('wal_checkpoint(TRUNCATE)');
    }
    console.log(JSON.stringify({ applied: true, ...result, vacuumed: vacuum, before, after: size() }, null, 2));
  }
} catch (error) { console.error(`Pricing history cleanup failed: ${error.message}`); process.exitCode = 1; }
finally {
  if (owner) db?.prepare('DELETE FROM BettingWorkerLock WHERE Owner=?').run(owner);
  db?.close();
}
