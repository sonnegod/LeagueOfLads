import Database from 'better-sqlite3';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import {apiErrorLabel,safeApiErrorContext} from './apiErrorDetails.js';

export const LATENCY_BUCKETS = [25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000];
const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
export const localDay = date => dayFormatter.format(date);
const hourFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23',
});
const localHour = date => Number(hourFormatter.format(date));
const percent = (part, total) => total ? Math.round(part / total * 1000) / 10 : 0;
const shiftDay = (day, offset) => {
  const value = new Date(`${day}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
};

// This database deliberately has no Steam IDs, individual URLs, request bodies, or IPs.
export class SiteAnalyticsStore {
  constructor(filename, { now = () => new Date() } = {}) {
    if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new Database(filename);
    this.now = now;
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 1000');
    this.db.pragma('cache_size = -2048');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS SiteMetadata (Key TEXT PRIMARY KEY, Value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS SiteViewerAccounts (Visitor TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS SitePageDays (
        Day TEXT NOT NULL, Visitor TEXT NOT NULL, Page TEXT NOT NULL, Views INTEGER NOT NULL,
        PRIMARY KEY (Day, Visitor, Page));
      CREATE TABLE IF NOT EXISTS SiteTrafficHours (
        Day TEXT NOT NULL, Hour INTEGER NOT NULL CHECK (Hour BETWEEN 0 AND 23),
        Visitor TEXT NOT NULL, Views INTEGER NOT NULL,
        PRIMARY KEY (Day, Hour, Visitor));
      CREATE TABLE IF NOT EXISTS SiteApiDays (
        Day TEXT NOT NULL, Status INTEGER NOT NULL, Bucket INTEGER NOT NULL,
        Count INTEGER NOT NULL, PRIMARY KEY (Day, Status, Bucket));
      CREATE TABLE IF NOT EXISTS SiteApiErrorDays (
        Day TEXT NOT NULL, Status INTEGER NOT NULL, Method TEXT NOT NULL, Route TEXT NOT NULL,
        Count INTEGER NOT NULL, PRIMARY KEY (Day, Status, Method, Route));
    `);
    this.db.prepare('INSERT OR IGNORE INTO SiteMetadata VALUES (?, ?)')
      .run('salt', randomBytes(32).toString('hex'));
    this.salt = this.db.prepare("SELECT Value FROM SiteMetadata WHERE Key = 'salt'").get().Value;
    this.pendingApi = new Map();
    this.pendingApiErrors = new Map();
    this.anonymousHistoryRemoved=Boolean(this.db.prepare("SELECT 1 FROM SiteMetadata WHERE Key='anonymousHistoryRemovedAt'").get());
    this.writeViewer = this.db.transaction((visitor, day, hour, timestamp) => {
      this.beginCollection();
      this.db.prepare('INSERT OR IGNORE INTO SiteViewerAccounts VALUES (?)').run(visitor);
      this.db.prepare('INSERT OR IGNORE INTO SiteMetadata VALUES (?, ?)').run('hourlyStartedAt', timestamp);
      // Reuse the retained viewing tables so existing signed-in history stays available.
      // New entries carry no page category, referral source or browser identifier.
      this.db.prepare(`INSERT INTO SitePageDays VALUES (?, ?, 'viewer', 1)
        ON CONFLICT(Day, Visitor, Page) DO UPDATE SET Views = Views + 1`).run(day, visitor);
      this.db.prepare(`INSERT INTO SiteTrafficHours VALUES (?, ?, ?, 1)
        ON CONFLICT(Day, Hour, Visitor) DO UPDATE SET Views = Views + 1`).run(day, hour, visitor);
    });
    this.timer = setInterval(() => {
      try { this.flush(); } catch { /* A telemetry failure must not interrupt the website. */ }
    }, 15000);
    this.timer.unref();
  }

  beginCollection() {
    this.db.prepare('INSERT OR IGNORE INTO SiteMetadata VALUES (?, ?)')
      .run('startedAt', this.now().toISOString());
  }

  viewerKey(playerId) {
    return createHmac('sha256', this.salt).update(`player:${playerId}`).digest('hex');
  }

  removeAnonymousHistory(directory) {
    if(this.anonymousHistoryRemoved)return {alreadyClean:true,removed:0};
    const result=this.db.transaction(()=>{
      if(this.db.prepare("SELECT 1 FROM SiteMetadata WHERE Key='anonymousHistoryRemovedAt'").get())return {alreadyClean:true,removed:0};
      const register=this.db.prepare('INSERT OR IGNORE INTO SiteViewerAccounts VALUES (?)');
      for(const player of directory){
        if(!/^\d+$/.test(String(player.playerId))||BigInt(player.playerId)<=0n||BigInt(player.playerId)>=4294967295n)continue;
        register.run(this.viewerKey((76561197960265728n+BigInt(player.playerId)).toString()));
      }
      const removedByTable={};
      for(const table of ['SiteVisitors','SiteVisitorDays','SitePageDays','SiteTrafficHours','SiteEventDays']){
        if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
        removedByTable[table]=this.db.prepare(`DELETE FROM ${table} WHERE NOT EXISTS
          (SELECT 1 FROM SiteViewerAccounts a WHERE a.Visitor=${table}.Visitor)`).run().changes;
      }
      this.db.prepare("INSERT INTO SiteMetadata VALUES ('anonymousHistoryRemovedAt',?)").run(this.now().toISOString());
      return {alreadyClean:false,removed:Object.values(removedByTable).reduce((total,count)=>total+count,0),removedByTable};
    }).immediate();
    this.anonymousHistoryRemoved=true;
    return result;
  }

  recordViewer(playerId) {
    if (typeof playerId !== 'string' || !/^\d{17}$/.test(playerId)) return;
    const now = this.now(), day = localDay(now);
    this.prune(day);
    const visitor = this.viewerKey(playerId);
    this.writeViewer(visitor, day, localHour(now), now.toISOString());
  }

  recordApi(status, duration, details) {
    const day = localDay(this.now());
    const bucket = LATENCY_BUCKETS.find(value => duration <= value) ?? 60000;
    // Keep existing latency totals; error details below use only method and route template.
    const category = status >= 500 ? 500 : status === 413 ? 413 : status >= 400 ? 400 : 200;
    const key = `${day}|${category}|${bucket}`;
    this.pendingApi.set(key, (this.pendingApi.get(key) || 0) + 1);
    if(Number.isInteger(status)&&status>=400&&status<=599){
      const {method,route}=safeApiErrorContext(details);
      const errorKey=JSON.stringify([day,status,method,route]);
      this.pendingApiErrors.set(errorKey,(this.pendingApiErrors.get(errorKey)||0)+1);
      this.errorDetailsStartedAt??=this.now().toISOString();
    }
    if (this.pendingApi.size > 100||this.pendingApiErrors.size>100) this.flush();
  }

  flush() {
    if (this.pendingApi.size) {
      this.db.transaction(() => {
        this.beginCollection();
        const stmt = this.db.prepare(`INSERT INTO SiteApiDays VALUES (?, ?, ?, ?)
          ON CONFLICT(Day, Status, Bucket) DO UPDATE SET Count = Count + excluded.Count`);
        for (const [key, count] of this.pendingApi) stmt.run(...key.split('|'), count);
        if(this.pendingApiErrors.size){
          this.db.prepare('INSERT OR IGNORE INTO SiteMetadata VALUES (?,?)').run('apiErrorsStartedAt',this.errorDetailsStartedAt);
          const errorStmt=this.db.prepare(`INSERT INTO SiteApiErrorDays VALUES (?,?,?,?,?)
            ON CONFLICT(Day,Status,Method,Route) DO UPDATE SET Count=Count+excluded.Count`);
          for(const [key,count] of this.pendingApiErrors)errorStmt.run(...JSON.parse(key),count);
        }
      })();
      this.pendingApi.clear();
      this.pendingApiErrors.clear();
    }
    this.prune(localDay(this.now()));
  }

  prune(day) {
    if (day === this.prunedDay) return;
    const cutoff = shiftDay(day, -89);
    this.db.transaction(() => {
      for (const table of ['SiteVisitorDays', 'SitePageDays', 'SiteTrafficHours', 'SiteEventDays', 'SiteApiDays','SiteApiErrorDays']) {
        if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
          this.db.prepare(`DELETE FROM ${table} WHERE Day < ?`).run(cutoff);
      }
      // Let retired anonymous/event records expire under the original retention policy.
      if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='SiteVisitors'").get()) {
        this.db.prepare('DELETE FROM SiteVisitors WHERE LastDay < ?').run(cutoff);
        this.db.prepare('UPDATE SiteVisitors SET FirstDay = ? WHERE FirstDay < ?').run(cutoff, cutoff);
      }
      this.db.prepare(`DELETE FROM SiteViewerAccounts WHERE NOT EXISTS (SELECT 1 FROM SitePageDays p WHERE p.Visitor=SiteViewerAccounts.Visitor)
        AND NOT EXISTS (SELECT 1 FROM SiteTrafficHours h WHERE h.Visitor=SiteViewerAccounts.Visitor)`).run();
    })();
    this.prunedDay = day;
  }

  viewerActivity(from, to, days, directory) {
    if (!directory.length) return [];
    const names = new Map();
    for (const player of directory) {
      if (!/^\d+$/.test(String(player.playerId)) || BigInt(player.playerId) <= 0n || BigInt(player.playerId) >= 4294967295n) continue;
      const steamId = (76561197960265728n + BigInt(player.playerId)).toString();
      const visitor = this.viewerKey(steamId);
      names.set(visitor, { playerId: String(player.playerId), name: String(player.name || `Player ${player.playerId}`) });
    }
    const daily = this.db.prepare(`SELECT Visitor,Day,SUM(Views) views FROM SitePageDays
      WHERE Day BETWEEN ? AND ? GROUP BY Visitor,Day ORDER BY Day`).all(from, to);
    const viewers = new Map();
    for (const day of daily) {
      const player = names.get(day.Visitor); if (!player) continue;
      if (!viewers.has(day.Visitor)) viewers.set(day.Visitor, { ...player, activeDays: 0, pageViews: 0, lastSeen: day.Day,
        activity: Array(days === 1 ? 24 : days).fill(0) });
      const row = viewers.get(day.Visitor);
      row.activeDays++; row.pageViews += day.views; row.lastSeen = day.Day;
      if (days !== 1) row.activity[Math.round((Date.parse(day.Day) - Date.parse(from)) / 86400000)] = day.views;
    }
    if (days === 1) {
      for (const hour of this.db.prepare('SELECT Visitor,Hour,Views FROM SiteTrafficHours WHERE Day=?').all(to)) {
        const row = viewers.get(hour.Visitor); if (row) row.activity[hour.Hour] += hour.Views;
      }
    }
    return [...viewers.values()].sort((a, b) => b.activeDays - a.activeDays || b.pageViews - a.pageViews || a.name.localeCompare(b.name));
  }

  report(days = 7, enabled = true, directory = []) {
    if (![1, 7, 30].includes(days)) throw new RangeError('Choose 1, 7, or 30 days');
    this.flush();
    const now = this.now(), to = localDay(now), from = shiftDay(to, 1 - days);
    const rows = (sql, ...args) => this.db.prepare(sql).all(...args);
    const api = rows('SELECT Status, Bucket, SUM(Count) n FROM SiteApiDays WHERE Day BETWEEN ? AND ? GROUP BY Status, Bucket', from, to);
    const errorCodes=rows('SELECT Status status,SUM(Count) count FROM SiteApiErrorDays WHERE Day BETWEEN ? AND ? GROUP BY Status',from,to);
    const sumCodes=(min,max)=>errorCodes.filter(row=>row.status>=min&&row.status<=max).reduce((sum,row)=>sum+row.count,0);
    // The old 400 category excludes 413. Subtract detailed counts to preserve earlier grouped totals.
    const old4xx=Math.max(0,api.filter(row=>row.Status===400).reduce((sum,row)=>sum+row.n,0)-sumCodes(400,499)+sumCodes(413,413));
    const old5xx=Math.max(0,api.filter(row=>row.Status===500).reduce((sum,row)=>sum+row.n,0)-sumCodes(500,599));
    const all413=api.filter(row=>row.Status===413).reduce((sum,row)=>sum+row.n,0);
    const old413=Math.max(0,all413-sumCodes(413,413));
    const statuses=errorCodes.filter(row=>row.status!==413).map(row=>({...row,label:apiErrorLabel(row.status)}));
    if(all413)statuses.push({status:413,label:apiErrorLabel(413),count:all413});
    if(old4xx)statuses.push({status:null,family:'4xx',label:'Earlier rejections · status unavailable',count:old4xx});
    if(old5xx)statuses.push({status:null,family:'5xx',label:'Earlier server errors · status unavailable',count:old5xx});
    statuses.sort((a,b)=>b.count-a.count||(a.status||0)-(b.status||0));
    const requests = api.reduce((sum, row) => sum + row.n, 0);
    let cumulative = 0;
    const p95 = [...api].sort((a, b) => a.Bucket - b.Bucket).find(row => {
      cumulative += row.n;
      return cumulative >= Math.ceil(requests * .95);
    })?.Bucket ?? null;
    return {
      isPreview: false, collectionEnabled: enabled,
      startedAt: this.db.prepare("SELECT Value FROM SiteMetadata WHERE Key = 'startedAt'").get()?.Value || null,
      retentionDays: 90, days, timezone: 'America/New_York', period: { from, to },
      viewers: this.viewerActivity(from, to, days, directory),
      health: { requests, p95ResponseMs: p95,
        errorBreakdown:{startedAt:this.db.prepare("SELECT Value FROM SiteMetadata WHERE Key='apiErrorsStartedAt'").get()?.Value||null,
          statuses,legacyRequests:old4xx+old5xx+old413,
          routes:rows(`SELECT Status status,Method method,Route route,SUM(Count) count FROM SiteApiErrorDays
            WHERE Day BETWEEN ? AND ? GROUP BY Status,Method,Route ORDER BY count DESC,Status,Method,Route LIMIT 20`,from,to)
            .map(row=>({...row,label:apiErrorLabel(row.status)}))},
        apiErrorPercent: percent(api.filter(row => row.Status >= 400).reduce((sum, row) => sum + row.n, 0), requests),
        issues: [
          { name: 'Server errors (5xx)', count: api.filter(row => row.Status === 500).reduce((sum, row) => sum + row.n, 0) },
          { name: 'Rejected requests (4xx)', count: api.filter(row => row.Status >= 400 && row.Status < 500).reduce((sum, row) => sum + row.n, 0) },
          { name: 'Payloads too large (413)', count: api.filter(row => row.Status === 413).reduce((sum, row) => sum + row.n, 0) },
        ] },
    };
  }

  close() { clearInterval(this.timer); this.flush(); this.db.close(); }
}
