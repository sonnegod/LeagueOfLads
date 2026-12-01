import { fetchOpenDota } from './openDotaClient.js';
export { GLOBAL_META_MAX_AGE_MS, GLOBAL_META_SCOPE } from '../shared/draftGlobalMeta.js';

export const GLOBAL_META_SOURCE = 'https://api.opendota.com/api/heroStats';
const day = 86400000;

export function ensureGlobalHeroMetaSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS PublicHeroMetaSnapshots (
    DayUtc TEXT PRIMARY KEY, ObservedAtUtc TEXT NOT NULL, HeroesJson TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS PublicHeroMetaSync (
      Id INTEGER PRIMARY KEY CHECK(Id=1), LastAttemptAtUtc TEXT NOT NULL,
      LastSuccessAtUtc TEXT, ErrorCode TEXT);`);
}

export function normalizeGlobalHeroMeta(rows) {
  if (!Array.isArray(rows) || rows.length < 50 || rows.length > 500) throw new Error('Invalid global hero statistics');
  const seen = new Set(), heroes = {};
  let total = 0;
  for (const row of rows) {
    const id = row.id, picks = row.pub_pick, wins = row.pub_win;
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id) || !Number.isSafeInteger(picks) || picks < 0
      || !Number.isSafeInteger(wins) || wins < 0 || wins > picks) throw new Error('Invalid global hero counts');
    seen.add(id); total += picks;
    heroes[id] = { picks, wins, cmEnabled: row.cm_enabled !== false };
  }
  if (!Number.isSafeInteger(total) || total < 1000) throw new Error('Insufficient global hero counts');
  for (const hero of Object.values(heroes)) {
    // Share of PLAYER hero selections, not the fraction of ten-player matches.
    hero.pickShare = hero.picks / total;
    hero.winRate = (hero.wins + 10) / (hero.picks + 20);
  }
  return heroes;
}

export async function refreshGlobalHeroMeta(db, { now = () => new Date(), fetchImpl = fetchOpenDota } = {}) {
  ensureGlobalHeroMetaSchema(db);
  const clock = typeof now === 'function' ? now : () => now;
  const at = clock().toISOString(), date = at.slice(0, 10);
  const claimed = db.transaction(() => {
    if (db.prepare('SELECT 1 FROM PublicHeroMetaSnapshots WHERE DayUtc=?').get(date)) return false;
    const last = db.prepare('SELECT LastAttemptAtUtc FROM PublicHeroMetaSync WHERE Id=1').get()?.LastAttemptAtUtc;
    if (last && last.slice(0, 10) >= date) return false;
    db.prepare(`INSERT INTO PublicHeroMetaSync VALUES(1,?,NULL,NULL)
      ON CONFLICT(Id) DO UPDATE SET LastAttemptAtUtc=excluded.LastAttemptAtUtc,ErrorCode=NULL`).run(at);
    return true;
  }).immediate();
  if (!claimed) return { skipped: true, reason: 'already_attempted_today' };
  try {
    const response = await fetchImpl(GLOBAL_META_SOURCE, { method: 'GET', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Global hero request failed (${response.status})`);
    const heroes = normalizeGlobalHeroMeta(await response.json());
    const captured = clock();
    db.transaction(() => {
      db.prepare('INSERT INTO PublicHeroMetaSnapshots VALUES(?,?,?)').run(date, captured.toISOString(), JSON.stringify(heroes));
      db.prepare('UPDATE PublicHeroMetaSync SET LastSuccessAtUtc=?,ErrorCode=NULL WHERE Id=1').run(captured.toISOString());
      db.prepare('DELETE FROM PublicHeroMetaSnapshots WHERE ObservedAtUtc<?').run(new Date(captured.getTime() - 180 * day).toISOString());
    })();
    return { observedAt: captured.toISOString(), heroes: Object.keys(heroes).length };
  } catch (error) {
    db.prepare("UPDATE PublicHeroMetaSync SET ErrorCode='FETCH_FAILED' WHERE Id=1").run();
    throw error;
  }
}
