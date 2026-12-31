// Rank games inside the selected league before aggregating. Older seasons
// have no DatePlayed, so use match IDs for a consistent order across seasons.
function cards(db,sql,leagueId) {
  const league = leagueId && leagueId!=='all' ? leagueId : null;
  return db.prepare(sql).all({league}).map(({Recent,...row})=>({...row,recent:JSON.parse(Recent)}));
}

export function playerCards(db,leagueId) {
  return cards(db,`WITH games AS (
    SELECT p.PlayerId,p.MatchId,p.Winner,p.Kills,p.Deaths,p.Assists,
      ROW_NUMBER() OVER (PARTITION BY p.PlayerId ORDER BY p.MatchId DESC) AS recency
    FROM MatchPlayer p JOIN MatchLeague l ON l.MatchId=p.MatchId
    WHERE @league IS NULL OR l.LeagueId=@league
  ), totals AS (
    SELECT PlayerId,COUNT(*) AS GamesPlayed,SUM(Winner) AS Wins,ROUND(100.0*AVG(Winner),2) AS WinPercentage,
      ROUND(1.0*(SUM(Kills)+SUM(Assists))/MAX(SUM(Deaths),1),2) AS KDA,
      json_group_array(json_object('id',MatchId,'won',Winner) ORDER BY MatchId)
        FILTER (WHERE recency<=5) AS Recent
    FROM games GROUP BY PlayerId
  )
  SELECT t.*,CAST(p.PlayerName AS TEXT) AS PlayerName
  FROM totals t JOIN PlayerInfo p ON t.PlayerId=p.PlayerId
  ORDER BY GamesPlayed DESC`,leagueId);
}

export function playerSeasonTeams(db,playerId,leagueId) {
  return db.prepare(`SELECT t.TeamId,COALESCE(n.DisplayName,t.TeamName) AS TeamName,
      COUNT(DISTINCT p.MatchId) AS GamesPlayed,ROUND(100.0*AVG(p.Winner),2) AS WinPercentage
    FROM MatchPlayer p JOIN MatchLeague l ON l.MatchId=p.MatchId
    JOIN MatchTeamPlayer m ON m.MatchId=p.MatchId AND m.PlayerId=p.PlayerId
    JOIN TeamInfo t ON t.TeamId=m.TeamId
    LEFT JOIN LeagueTeamNames n ON n.TeamId=t.TeamId AND n.LeagueId=l.LeagueId
    WHERE p.PlayerId=? AND l.LeagueId=?
    GROUP BY t.TeamId ORDER BY GamesPlayed DESC,TeamName`).all(playerId,leagueId);
}

export function teamCards(db,leagueId) {
  return cards(db,`WITH matches AS (
    SELECT m.MatchId,m.TeamRad,m.TeamDire,m.WinnerId,l.LeagueId,l.LeagueName
    FROM MatchTeam m JOIN MatchLeague ml ON ml.MatchId=m.MatchId
    JOIN LeagueInfo l ON l.LeagueId=ml.LeagueId
    WHERE @league IS NULL OR ml.LeagueId=@league
  ), sides AS (
    SELECT *,TeamRad AS TeamId FROM matches
    UNION ALL
    -- A few older games use the same placeholder ID on both sides.
    SELECT *,TeamDire AS TeamId FROM matches WHERE TeamDire IS NOT TeamRad
  ), games AS (
    SELECT s.*,CASE WHEN s.TeamRad<>s.TeamDire AND s.WinnerId IN (s.TeamRad,s.TeamDire)
      THEN s.WinnerId=s.TeamId END AS Won,
      ROW_NUMBER() OVER (PARTITION BY s.TeamId ORDER BY s.MatchId DESC) AS recency
    FROM sides s
  )
  SELECT g.TeamId,MAX(CASE WHEN recency=1 THEN COALESCE(n.DisplayName,t.TeamName) END) AS TeamName,
    MAX(CASE WHEN recency=1 THEN g.LeagueName END) AS LeagueName,COUNT(DISTINCT g.LeagueId) AS Leagues,
    COUNT(*) AS GamesPlayed,TOTAL(Won) AS Wins,COUNT(*)-COUNT(Won) AS Unresolved,
    ROUND(100.0*TOTAL(Won)/COUNT(*),2) AS WinPercentage,
    json_group_array(json_object('id',g.MatchId,'won',Won) ORDER BY g.MatchId)
      FILTER (WHERE recency<=5) AS Recent
  FROM games g JOIN TeamInfo t ON t.TeamId=g.TeamId
  LEFT JOIN LeagueTeamNames n ON n.TeamId=g.TeamId AND n.LeagueId=g.LeagueId
  GROUP BY g.TeamId ORDER BY GamesPlayed DESC`,leagueId);
}

export function seasonCards(db, leagues) {
  const stats = db.prepare(`WITH games AS (
    SELECT ml.LeagueId,ml.MatchId,m.TeamRad,m.TeamDire,
      CASE WHEN m.StartTimeUtc>0 THEN m.StartTimeUtc
        WHEN length(ml.DatePlayed)=10 THEN unixepoch(ml.DatePlayed||'T12:00:00Z')
        ELSE unixepoch(ml.DatePlayed) END AS Started
    FROM MatchLeague ml JOIN MatchTeam m USING(MatchId)
  ), teams AS (
    SELECT LeagueId,TeamRad AS TeamId FROM games WHERE TeamRad>0
    UNION SELECT LeagueId,TeamDire FROM games WHERE TeamDire>0
  ), totals AS (
    SELECT g.LeagueId, COUNT(DISTINCT g.MatchId) AS GamesPlayed,
      COUNT(DISTINCT p.PlayerId) FILTER (WHERE p.PlayerId>0) AS Players,
      MIN(g.Started) AS FirstGame
    FROM games g LEFT JOIN MatchPlayer p USING(MatchId) GROUP BY g.LeagueId
  )
  SELECT l.LeagueId,l.Active,t.FirstGame,COALESCE(t.GamesPlayed,0) AS GamesPlayed,
    COALESCE(t.Players,0) AS Players,
    COALESCE(NULLIF((SELECT COUNT(DISTINCT TeamId) FROM LeagueGroups WHERE LeagueId=l.LeagueId AND TeamId>0),0),
      (SELECT COUNT(*) FROM teams WHERE LeagueId=l.LeagueId)) AS Teams,
    (b.PlayoffStructure IS NOT NULL AND (l.Active=0 OR (s.GroupEndMatchId>0 AND s.TieBreakerEndMatchId>0))) AS HasPlayoffs
  FROM LeagueInfo l LEFT JOIN totals t USING(LeagueId)
    LEFT JOIN PlayoffBracket b USING(LeagueId) LEFT JOIN LeagueStageBoundaries s USING(LeagueId)`).all();
  const byLeague = new Map(stats.map(row => [row.LeagueId, row]));
  return leagues.map(league => ({ ...league, ...byLeague.get(league.LeagueId) }));
}
