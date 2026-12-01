import {ANALYTICS_DEFAULTS} from '../analytics/config.js';

export function ensurePublicScoutingSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS PublicPlayerSync (
    PlayerId INTEGER PRIMARY KEY, LastAttemptAt TEXT NOT NULL, LastSuccessAt TEXT, ErrorCode TEXT,
    HistoryLookbackDays INTEGER NOT NULL DEFAULT 0, HistoryRefreshedAt TEXT);
    CREATE INDEX IF NOT EXISTS idx_PublicMatchPlayer_PlayerId_DateCreated ON PublicMatchPlayer(PlayerId, DateCreated);
    CREATE INDEX IF NOT EXISTS idx_PublicMatchPlayer_DateCreated_HeroId ON PublicMatchPlayer(DateCreated, HeroId);`);
  const columns=new Set(db.pragma('table_info(PublicPlayerSync)').map(column=>column.name));
  if(!columns.has('HistoryLookbackDays'))db.exec('ALTER TABLE PublicPlayerSync ADD COLUMN HistoryLookbackDays INTEGER NOT NULL DEFAULT 0');
  if(!columns.has('HistoryRefreshedAt'))db.exec('ALTER TABLE PublicPlayerSync ADD COLUMN HistoryRefreshedAt TEXT');
}

export function publicSyncLookbackDays(db,playerId,now=new Date()) {
  const sync=db.prepare('SELECT * FROM PublicPlayerSync WHERE PlayerId=?').get(playerId);
  const full=ANALYTICS_DEFAULTS.publicLookbackDays,day=86400000;
  const success=Date.parse(sync?.LastSuccessAt),history=Date.parse(sync?.HistoryRefreshedAt);
  // New players and pre-upgrade syncs need the complete window. A weekly
  // rescan also picks up older matches newly exposed by a public profile.
  if(!(sync?.HistoryLookbackDays>=full)||!Number.isFinite(success)||!Number.isFinite(history)
    ||success>now.getTime()||history>now.getTime()||now.getTime()-history>=7*day)return full;
  // Overlap the last successful run to cover delayed match availability.
  return Math.min(full,Math.max(2,Math.ceil((now.getTime()-success)/day)+1));
}

export function recordPublicSync(db, playerId, succeeded, errorCode = null, {lookbackDays=0,now=new Date()}={}) {
  const at = now.toISOString();
  db.prepare(`INSERT INTO PublicPlayerSync (PlayerId,LastAttemptAt,LastSuccessAt,ErrorCode,HistoryLookbackDays,HistoryRefreshedAt) VALUES (?,?,?,?,?,?)
    ON CONFLICT(PlayerId) DO UPDATE SET LastAttemptAt=excluded.LastAttemptAt,
    LastSuccessAt=COALESCE(excluded.LastSuccessAt,PublicPlayerSync.LastSuccessAt),ErrorCode=excluded.ErrorCode,
    HistoryLookbackDays=MAX(PublicPlayerSync.HistoryLookbackDays,excluded.HistoryLookbackDays),
    HistoryRefreshedAt=COALESCE(excluded.HistoryRefreshedAt,PublicPlayerSync.HistoryRefreshedAt)`)
    .run(playerId, at, succeeded ? at : null, succeeded ? null : String(errorCode || 'FETCH_FAILED').slice(0, 40),
      succeeded?lookbackDays:0,succeeded&&lookbackDays>=ANALYTICS_DEFAULTS.publicLookbackDays?at:null);
}

export function publicScoutingPlayers(db) {
  // Include website signups before their first official match, and retain recent league players.
  const season = db.prepare("SELECT SeasonId FROM LeagueSeasons WHERE Status <> 'ended' ORDER BY SeasonId DESC LIMIT 1").get();
  const league = db.prepare(`SELECT LeagueId FROM LeagueInfo ORDER BY Active DESC, LeagueId DESC LIMIT 1`).get();
  return db.prepare(`SELECT DISTINCT p.PlayerId, CAST(p.PlayerName AS TEXT) PlayerName FROM PlayerInfo p
    WHERE p.PlayerId > 0 AND (EXISTS (SELECT 1 FROM MatchPlayer mp JOIN MatchLeague ml ON ml.MatchId=mp.MatchId
      WHERE ml.LeagueId = ? AND mp.PlayerId=p.PlayerId)
    OR EXISTS (SELECT 1 FROM SeasonTeamPlayers sp JOIN SeasonTeams t ON t.TeamSubmissionId=sp.TeamSubmissionId
      WHERE t.SeasonId=? AND sp.PlayerId=p.PlayerId)
    OR EXISTS (SELECT 1 FROM TeamRosterPlayers rp JOIN SeasonTeams t ON t.TeamSubmissionId=rp.TeamSubmissionId
      WHERE t.SeasonId=? AND rp.PlayerId=p.PlayerId)) ORDER BY p.PlayerName COLLATE NOCASE`)
    .all(league?.LeagueId || null, season?.SeasonId || null, season?.SeasonId || null);
}
