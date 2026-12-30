import 'dotenv/config';
import Database from 'better-sqlite3';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {createLogoLookup,openLogoCache} from '../../config/teamLogos.js';

const options = {apiKey:process.env.STEAM_API_KEY};
if (!options.apiKey) throw new Error('Set STEAM_API_KEY to sync team logos');
const args = process.argv.slice(2);
if (args.some(arg=>!/^--(force|missing|(league|limit)=[1-9]\d*)$/.test(arg))) {
  throw new Error('Usage: node scripts/league/syncTeamLogos.js [--league=ID] [--limit=N] [--force] [--missing]');
}
const numberArg = key=>Number(args.find(arg=>arg.startsWith('--'+key+'='))?.split('=')[1])||null;
const db = new Database(fileURLToPath(new URL('../../db/LadsData.db',import.meta.url)),{readonly:true});
const teams = db.prepare(`WITH sides AS (
    SELECT TeamRad TeamId,MatchId FROM MatchTeam UNION ALL SELECT TeamDire,MatchId FROM MatchTeam
  ), teams AS (
  SELECT s.TeamId,CAST(t.TeamName AS TEXT) TeamName,MAX(l.Active) Active,
    MAX(s.MatchId) MatchId,json_group_array(DISTINCT n.DisplayName) AS Aliases
  FROM sides s JOIN MatchLeague m ON m.MatchId=s.MatchId JOIN LeagueInfo l ON l.LeagueId=m.LeagueId
  JOIN TeamInfo t ON t.TeamId=s.TeamId
  LEFT JOIN LeagueTeamNames n ON n.LeagueId=m.LeagueId AND n.TeamId=s.TeamId
  WHERE s.TeamId>0 AND (@league IS NULL OR m.LeagueId=@league)
  GROUP BY s.TeamId
  )
  SELECT teams.*,m.LeagueId FROM teams JOIN MatchLeague m ON m.MatchId=teams.MatchId
  ORDER BY Active DESC,teams.MatchId DESC`).all({league:numberArg('league')});
db.close();

const cache = openLogoCache();
const lookup = createLogoLookup(cache,options);
const pending = teams.filter(team=>{
  const current = cache.info(team.TeamId);
  if (args.includes('--missing')) return !current?.LogoId;
  return !current || args.includes('--force') || Date.now()-current.CheckedAt>(team.Active?7:90)*86400000;
}).slice(0,numberArg('limit')??teams.length);
const stats = {eligible:teams.length,queued:pending.length,updated:0,unchanged:0,unavailable:0,failed:0};
console.log('Team logos:',stats.queued,'to check');
let failures=0;
try {
  for (const team of pending) {
    const {TeamId} = team;
    try {
      const logo = await lookup(team);
      if (!logo) {
        cache.checked(TeamId);
        stats.unavailable++;
      } else if (await cache.refresh(TeamId,logo,options)) stats.updated++;
      else stats.unchanged++;
      failures=0;
    } catch (error) {
      if (error.status===404) {
        // Steam can retain a handle after the uploaded image is gone.
        cache.checked(TeamId);
        stats.unavailable++;
        failures=0;
      } else {
        stats.failed++;
        console.warn('Team logo unavailable',TeamId,error.status||error.name);
        if ([401,403,429].includes(error.status)||++failures>=5) break;
      }
    }
    await wait(200);
  }
  console.log('Team logos:',stats);
  if (stats.failed) process.exitCode=1;
} finally {
  cache.close();
}
