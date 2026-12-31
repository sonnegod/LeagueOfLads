import { hasTable } from './matchResultsSchema.js';

// Never use inferred lineups in any season with a finalized signup roster.
const eligibleSeason = `s.Status='ended' AND NOT EXISTS (
  SELECT 1 FROM SeasonTeams t JOIN TeamRosterPlayers r USING(TeamSubmissionId)
  WHERE t.SeasonId=s.SeasonId
)`;

// One appearance per match. Ignore ambiguous records that put a player on both sides.
function candidates(db, seasonId = null) {
  return db.prepare(`WITH appearances AS (
    SELECT s.SeasonId,p.MatchId,p.PlayerId,MIN(p.TeamId) TeamId
    FROM LeagueSeasons s JOIN MatchLeague l ON l.LeagueId=s.ExternalLeagueId
    JOIN MatchTeam m ON m.MatchId=l.MatchId
    JOIN MatchTeamPlayer p ON p.MatchId=m.MatchId AND p.TeamId IN (m.TeamRad,m.TeamDire)
    WHERE (@season IS NULL OR s.SeasonId=@season) AND ${eligibleSeason}
      AND p.PlayerId>0 AND p.TeamId>0 AND EXISTS (
        SELECT 1 FROM MatchPlayer a WHERE a.MatchId=p.MatchId AND a.PlayerId=p.PlayerId)
    GROUP BY s.SeasonId,p.MatchId,p.PlayerId HAVING COUNT(DISTINCT p.TeamId)=1
  )
  SELECT a.SeasonId,a.TeamId,a.PlayerId,COUNT(*) Games,MAX(a.MatchId) Latest,
    COALESCE(CAST(p.PlayerName AS TEXT),'Player '||a.PlayerId) PlayerName
  FROM appearances a LEFT JOIN PlayerInfo p ON p.PlayerId=a.PlayerId
  GROUP BY a.SeasonId,a.TeamId,a.PlayerId
  ORDER BY a.SeasonId,a.TeamId,Games DESC,Latest DESC,a.PlayerId`).all({season:seasonId});
}

// A confirmed championship roster always wins, including corrections made after the backfill.
export function legacyMembersSql(db) {
  const confirmed = `SELECT c.SeasonId,c.TeamId,c.PlayerId,c.Slot,'championship' Source,0 Revision
    FROM ChampionshipRosterPlayers c JOIN LeagueSeasons s USING(SeasonId)
    WHERE c.TeamId=s.ChampionTeamId AND ${eligibleSeason}`;
  if (!hasTable(db,'LegacyTeamRosterPlayers')) return confirmed;
  return `${confirmed}
    UNION ALL
    SELECT h.SeasonId,h.TeamId,h.PlayerId,h.Slot,h.Source,h.Revision
    FROM LegacyTeamRosterPlayers h JOIN LeagueSeasons s USING(SeasonId)
    WHERE ${eligibleSeason} AND NOT EXISTS (
      SELECT 1 FROM ChampionshipRosterPlayers c WHERE c.SeasonId=h.SeasonId
        AND c.TeamId=h.TeamId AND c.TeamId=s.ChampionTeamId)`;
}

function writeFive(db, seasonId, teamId, ids, source, revision) {
  const add = db.prepare(`INSERT INTO LegacyTeamRosterPlayers
    (SeasonId,TeamId,PlayerId,Slot,Source,Revision) VALUES(?,?,?,?,?,?)`);
  ids.forEach((id,slot) => add.run(seasonId,teamId,id,slot,source,revision));
}

// Schema creation and the initial snapshot commit together. A restart or new
// match never reranks a saved roster.
export function initializeLegacyRosters(db) {
  if (hasTable(db,'LegacyTeamRosterPlayers')) return 0;
  return db.transaction(() => {
    if (hasTable(db,'LegacyTeamRosterPlayers')) return 0;
    db.exec(`CREATE TABLE LegacyTeamRosterPlayers (
      SeasonId INTEGER NOT NULL REFERENCES LeagueSeasons(SeasonId),
      TeamId INTEGER NOT NULL CHECK(TeamId>0),
      PlayerId INTEGER NOT NULL CHECK(PlayerId>0),
      Slot INTEGER NOT NULL CHECK(Slot BETWEEN 0 AND 4),
      Source TEXT NOT NULL CHECK(Source IN ('generated','corrected')),
      Revision INTEGER NOT NULL,
      PRIMARY KEY(SeasonId,TeamId,PlayerId), UNIQUE(SeasonId,TeamId,Slot)
    )`);
    const saved = new Set(db.prepare(legacyMembersSql(db)).all().map(row=>`${row.SeasonId}:${row.TeamId}`));
    const groups = new Map();
    for (const row of candidates(db)) {
      const key = `${row.SeasonId}:${row.TeamId}`;
      if (saved.has(key)) continue;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(row);
    }
    let created = 0;
    for (const players of groups.values()) {
      if (players.length < 5) continue;
      const {SeasonId,TeamId} = players[0];
      writeFive(db,SeasonId,TeamId,players.slice(0,5).map(player=>player.PlayerId),'generated',1);
      created++;
    }
    return created;
  }).immediate();
}

export function legacyTeamRoster(db, teamId, leagueId) {
  if (!hasTable(db,'LegacyTeamRosterPlayers')) return null;
  const rows = db.prepare(`WITH roster AS (${legacyMembersSql(db)})
    SELECT s.SeasonId,s.ExternalLeagueId LeagueId,s.LeagueName,r.Source,r.TeamId,
      COALESCE(n.DisplayName,t.TeamName,'Team '||r.TeamId) TeamName,r.Slot,r.PlayerId,
      COALESCE(CAST(p.PlayerName AS TEXT),'Player '||r.PlayerId) PlayerName
    FROM roster r JOIN LeagueSeasons s USING(SeasonId)
    LEFT JOIN LeagueTeamNames n ON n.TeamId=r.TeamId AND n.LeagueId=s.ExternalLeagueId
    LEFT JOIN TeamInfo t ON t.TeamId=r.TeamId LEFT JOIN PlayerInfo p ON p.PlayerId=r.PlayerId
    WHERE r.TeamId=? AND (?='all' OR s.ExternalLeagueId=?)
    ORDER BY s.ExternalLeagueId DESC,r.Slot LIMIT 5`).all(teamId,leagueId,leagueId);
  if (rows.length !== 5 || rows[0].SeasonId !== rows[4].SeasonId) return null;
  const {SeasonId,LeagueId,LeagueName,TeamId,TeamName,Source} = rows[0];
  return { SeasonId,LeagueId,LeagueName,TeamId,TeamName,Source,SeasonStatus:'ended',
    players:rows.map(({PlayerId,PlayerName,Slot})=>({PlayerId,PlayerName,Slot})) };
}

export function reviewLegacyRosters(db, seasonId) {
  const teams = new Map();
  const selected = db.prepare(`WITH roster AS (${legacyMembersSql(db)})
    SELECT r.*,COALESCE(n.DisplayName,t.TeamName,'Team '||r.TeamId) TeamName
    FROM roster r JOIN LeagueSeasons s USING(SeasonId)
    LEFT JOIN TeamInfo t ON t.TeamId=r.TeamId
    LEFT JOIN LeagueTeamNames n ON n.LeagueId=s.ExternalLeagueId AND n.TeamId=r.TeamId
    WHERE r.SeasonId=? ORDER BY TeamName COLLATE NOCASE,r.TeamId,r.Slot`).all(seasonId);
  const memberships = new Map();
  for (const {TeamId,TeamName,Source,Revision,PlayerId} of selected) {
    if (!teams.has(TeamId)) teams.set(TeamId,{TeamId,TeamName,Source,Revision,playerIds:[],players:[]});
    teams.get(TeamId).playerIds.push(PlayerId);
    if (!memberships.has(PlayerId)) memberships.set(PlayerId,[]);
    memberships.get(PlayerId).push(TeamId);
  }
  for (const {TeamId,PlayerId,PlayerName,Games} of candidates(db,seasonId)) {
    const otherTeams = (memberships.get(PlayerId)||[]).filter(id=>id!==TeamId).map(id=>teams.get(id).TeamName);
    teams.get(TeamId)?.players.push({PlayerId,PlayerName,Games,otherTeams});
  }
  return [...teams.values()];
}

export function correctLegacyRoster(db, seasonId, teamId, {playerIds,revision}, audit) {
  const fail = (message,status=400) => { throw Object.assign(new Error(message),{status}); };
  if (!Array.isArray(playerIds) || playerIds.length !== 5 || new Set(playerIds).size !== 5
      || !playerIds.every(id=>Number.isSafeInteger(id) && id>0)) fail('Choose five different players.');
  return db.transaction(() => {
    const current = reviewLegacyRosters(db,seasonId).find(team=>team.TeamId===teamId);
    if (!current || current.Source === 'championship') fail('This roster is managed separately.',409);
    if (current.Revision !== revision) fail('The roster changed. Refresh and try again.',409);
    if (!playerIds.every(id=>current.players.some(p=>p.PlayerId===id)))
      fail('Players must have played for this team in the selected season.');
    db.prepare('DELETE FROM LegacyTeamRosterPlayers WHERE SeasonId=? AND TeamId=?').run(seasonId,teamId);
    writeFive(db,seasonId,teamId,playerIds,'corrected',revision+1);
    audit('Historical Roster Changed',`Season ${seasonId}, ${current.TeamName} (${teamId}): ${current.playerIds.join(', ')} → ${playerIds.join(', ')}`);
  }).immediate();
}
