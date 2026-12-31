import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

const header = 'LeagueId\tTeamId\tTeamName\tFirstPlace\tLastPlace\tSource';

export function legacyField(db, leagueId, {allowSaved = false} = {}) {
  const season = db.prepare(`SELECT l.LeagueId,l.LeagueName,s.ChampionTeamId
    FROM LeagueInfo l LEFT JOIN LeagueSeasons s ON s.ExternalLeagueId=l.LeagueId
    WHERE l.LeagueId=? AND l.Active=0 AND (? OR NOT EXISTS (
      SELECT 1 FROM PlayoffBracket b WHERE b.LeagueId=l.LeagueId AND b.PlayoffStructure IS NOT NULL
    ))`).get(leagueId,Number(allowSaved));
  if (!season) throw new Error('Choose an inactive season without a saved bracket.');
  const teams = db.prepare(`WITH field AS (
      SELECT m.TeamRad TeamId FROM MatchTeam m JOIN MatchLeague l USING(MatchId) WHERE l.LeagueId=@leagueId
      UNION SELECT m.TeamDire FROM MatchTeam m JOIN MatchLeague l USING(MatchId) WHERE l.LeagueId=@leagueId
    )
    SELECT f.TeamId,COALESCE(n.DisplayName,t.TeamName,'Team '||f.TeamId) TeamName
    FROM field f LEFT JOIN TeamInfo t USING(TeamId)
    LEFT JOIN LeagueTeamNames n ON n.LeagueId=@leagueId AND n.TeamId=f.TeamId
    WHERE f.TeamId>0 ORDER BY TeamName COLLATE NOCASE, f.TeamId`).all({leagueId});
  return { ...season, teams };
}

export function placementTemplate({ LeagueId, teams }) {
  const rows = teams.map(({TeamId, TeamName, first, last, source}) => {
    // Names are display hints. Keep spreadsheet software from evaluating them.
    const name = String(TeamName).replace(/[\t\r\n]+/g,' ').replace(/^\s*[=+@-]/, "'$&");
    return [LeagueId, TeamId, name, first, first === last ? '' : last, source].join('\t');
  });
  return [header, ...rows, ''].join('\n');
}

export function checkPlacements(field, text) {
  const [columns,...lines] = text.replace(/^\uFEFF/,'').split(/\r?\n/);
  if (columns !== header) throw new Error('Keep the original six template columns in order.');
  const eligible = new Set(field.teams.map(team => team.TeamId));
  const seen = new Set();
  const rows = [];
  for (const [i,line] of lines.entries()) {
    if (!line.trim()) continue;
    const cells = line.split('\t').map(cell => cell.trim());
    const [league, team, , start, end, source] = cells;
    const teamId = Number(team);
    if (cells.length > 6 || league !== String(field.LeagueId) || !eligible.has(teamId))
      throw new Error(`Row ${i+2} needs a matching league and team ID.`);
    if (seen.has(teamId)) throw new Error(`Row ${i+2} repeats team ${teamId}.`);
    seen.add(teamId);
    if (!start && !end) continue;
    const first = Number(start), last = Number(end || start);
    if (![first,last].every(Number.isSafeInteger) || first < 1 || last < first || last > eligible.size)
      throw new Error(`Check the placement range on row ${i+2}.`);
    if (first === 1 && (last !== 1 || (field.ChampionTeamId && field.ChampionTeamId !== teamId)))
      throw new Error(`Check the champion on row ${i+2} against the saved season record.`);
    rows.push({teamId,first,last,source});
  }
  if (!rows.length) throw new Error('No placements entered yet.');
  rows.sort((a,b) => a.first-b.first || a.last-b.last);
  for (let i=0; i<rows.length;) {
    const {first,last} = rows[i];
    if (first !== i+1) throw new Error(`Missing or overlapping placement at place ${i+1}.`);
    for (; i<last; i++) {
      if (rows[i]?.first !== first || rows[i]?.last !== last)
        throw new Error(`Expected ${last-first+1} teams in places ${first}–${last}.`);
    }
  }
  return rows;
}

function run([action, id, file]) {
  if (!['template','check'].includes(action) || !/^\d+$/.test(id) || !file?.endsWith('.tsv'))
    throw new Error('Usage: node scripts/legacy/playoffPlacements.js template|check LEAGUE_ID FILE.tsv');
  const db = new Database(fileURLToPath(new URL('../../db/LadsData.db',import.meta.url)), { readonly:true });
  try {
    const field = legacyField(db, Number(id));
    if (action === 'template') {
      writeFileSync(file,placementTemplate(field),{flag:'wx'});
      console.log(`${field.LeagueName} · ${field.teams.length} candidate teams written to ${file}.`);
    } else {
      const rows = checkPlacements(field,readFileSync(file,'utf8'));
      console.table(rows);
      console.log(`${field.LeagueName} · ${rows.length} placements checked. No database changes.`);
    }
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { run(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
