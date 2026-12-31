import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { generatePlayoffBracket, playoffMatches, playoffResult, playoffStartingSlots, resolvePlayoffProgression } from '../../shared/playoffBracket.js';
import { playoffPlacements } from '../../config/playerPlacements.js';
import { checkPlacements, legacyField, placementTemplate } from './playoffPlacements.js';

const normalize = value => String(value).trim().replace(/\s+/g,' ').toLowerCase();
const labelPattern = /^(?:[UL]B(?:\d+\.\d+|SF\d*|F)|GF)$/;
const columns = 'LeagueId\tSeries\tBestOf\tSeed1\tTeam1\tScore1\tSeed2\tTeam2\tScore2';

// A photo needs just one row per series, keeping the top team first.
function readSeries(text, leagueId) {
  const lines = text.replace(/^\uFEFF/,'').split(/\r?\n/);
  if (lines[0] !== columns) {
    if (lines[0].startsWith('LeagueId')) throw new Error('Keep the nine series columns in template order.');
    return readGrid(lines);
  }
  const matches = new Map();
  for (const [i,line] of lines.entries()) {
    if (!i || !line.trim()) continue;
    const cells = line.split('\t').map(cell => cell.trim());
    const [id,label,bestOf,seed1,name1,a,seed2,name2,b] = cells;
    if (cells.length !== 9 || id !== String(leagueId) || !labelPattern.test(label) || !/^[13579]$/.test(bestOf)
      || !name1 || !name2 || !/^[0-5]$/.test(a) || !/^[0-5]$/.test(b)) {
      throw new Error(`Check the league, label, format, names and scores on row ${i+1}.`);
    }
    if (matches.has(label)) throw new Error(`Duplicate series label ${label} on row ${i+1}.`);
    matches.set(label,{bestOf:Number(bestOf), sides:[
      {name:name1,score:Number(a),seed:seed1 || null},
      {name:name2,score:Number(b),seed:seed2 || null},
    ]});
  }
  return matches;
}

// A Sheets TSV retains the top-left cell of each merged range. Ignore spacing,
// headers, connector cells and colors. Never coerce an empty score to zero.
function readGrid(lines) {
  const grid = lines.map(line => line.split('\t').map(cell => cell.trim()));
  const matches = new Map();
  for (const [r,row] of grid.entries()) {
    for (const [c,cell] of row.entries()) {
      const label = cell.toUpperCase();
      if (!labelPattern.test(label)) continue;
      if (matches.has(label)) throw new Error(`Duplicate series label ${label} on row ${r+1}.`);
      const sides = [r-1,r+1].map(index => {
        const cells = grid[index] || [];
        const name = cells[c], score = cells.slice(c+1).find(Boolean);
        if (!name || !/^[0-5]$/.test(score)) {
          throw new Error(`${label} needs a team name and numeric score on row ${index+1}.`);
        }
        const seed = cells[c-1];
        return { name, score:Number(score), seed:/^[a-z]\d+$/i.test(seed) ? seed : null };
      });
      matches.set(label,{sides, bestOf:label === 'GF' ? 5 : 3});
    }
  }
  return matches;
}

function resolveNames(field, grid, mapping) {
  if (mapping && mapping.leagueId !== field.LeagueId) throw new Error('Team map belongs to a different league.');
  const overrides = new Map(Object.entries(mapping?.teams || {}).map(([name,id]) => [normalize(name),id]));
  const resolved = new Map(), errors = [];
  for (const {name} of [...grid.values()].flatMap(row=>row.sides)) {
    if (resolved.has(name)) continue;
    const key = normalize(name);
    const options = field.teams.filter(t => overrides.has(key) ? t.TeamId === overrides.get(key) : normalize(t.TeamName) === key);
    if (options.length !== 1) {
      errors.push(`${name} (${options.map(t => t.TeamId).join(', ') || 'no match'})`);
    }
    resolved.set(name, options[0]);
  }
  if (errors.length) throw new Error(`Map these sheet names to one season team ID each: ${errors.join(', ')}.`);
  return resolved;
}

function seriesLabel(game, bracket, grid) {
  if (game.bracket === 'grand') return 'GF';
  const prefix = game.bracket === 'upper' ? 'UB' : 'LB';
  const numbered = `${prefix}${game.round}.${game.matchNum}`;
  if (grid.has(numbered)) return numbered;
  const rounds = bracket[game.bracket+'Bracket'];
  if (game.round === rounds.length) return prefix+'F';
  if (game.round === rounds.length-1) {
    return prefix+'SF'+(rounds.at(-2).matches.length === 1 ? '' : game.matchNum);
  }
  return numbered;
}

export function buildLegacyBracket(field, text, mapping) {
  const grid = readSeries(text,field.LeagueId);
  const names = resolveNames(field,grid,mapping);
  // An upper draw always has one fewer series than entrants, including
  // teams with byes. Count distinct season IDs so aliases don't add teams.
  const upper = [...grid.keys()].filter(label => label.startsWith('UB')).length + 1;
  const total = new Set([...names.values()].map(team => team.TeamId)).size;
  const firstRoundDrops = mapping?.firstRoundDrops === true;
  const lower = firstRoundDrops ? [...grid.keys()].filter(label => /^LB1\.\d+$/.test(label)).length : total-upper;
  const byes = mapping?.upperByes;
  if (byes != null && !Array.isArray(byes)) throw new Error('Check the upper bye list.');
  if (lower < 0) throw new Error('Check the number of distinct teams in the bracket.');
  const teams = Array.from({length:upper+lower},(_,i) => ({Bracket:i < upper ? 'upper' : 'lower'}));
  const bracket = generatePlayoffBracket(teams,{firstRoundDrops,mirrorUpperDrops:mapping?.mirrorUpperDrops === true});
  bracket.source = 'legacy-sheet';
  const matches = playoffMatches(bracket);
  const byId = new Map(matches.map(game => [game.id,game]));
  for (const game of matches) {
    const label = seriesLabel(game, bracket, grid);
    const series = grid.get(label);
    if (!series) throw new Error(`Missing series ${label}. Check the round labels.`);
    grid.delete(label);
    game.sheetLabel = label;
    game.resultSource = 'manual';
    game.bestOf = series.bestOf;
    for (const [index,side] of series.sides.entries()) {
      const team = names.get(side.name);
      const key = 'team'+(index+1);
      game[key+'Id'] = team.TeamId;
      game[key+'Name'] = String(team.TeamName);
      game[key+'Score'] = side.score;
      game[key+'Seed'] = side.seed;
    }
    if (!playoffResult(game).complete) throw new Error(`${label} needs a decided best-of-${game.bestOf} score and two different teams.`);
  }
  if (grid.size) throw new Error(`Unexpected series: ${[...grid.keys()].join(', ')}.`);

  // The sheet puts upper-bracket drops on top. Keep the site's destination
  // matches, but take each slot from the recorded team order on the sheet.
  for (const game of matches) {
    const result = playoffResult(game);
    for (const kind of ['winner','loser']) {
      const target = byId.get(game[kind+'To']);
      if (!target) continue;
      const teamId = game['team'+result[kind+'Slot']+'Id'];
      const slot = [1,2].find(slot => target['team'+slot+'Id'] === teamId);
      if (!slot) throw new Error(`${game.sheetLabel} ${kind} must play in ${target.sheetLabel}.`);
      game[kind+'ToSlot'] = slot;
    }
  }
  const slots = playoffStartingSlots(bracket), entrants = new Set();
  const byeSlots = slots.filter(({match}) => match.bracket === 'upper' && match.round > 1);
  if (byes && byes.length !== byeSlots.length) throw new Error('List one bye team ID per upper bye.');
  for (const [i,{match,slot}] of byeSlots.entries()) {
    if (byes && byes[i] !== match['team'+slot+'Id']) throw new Error(`Check the team receiving a bye in ${match.sheetLabel}.`);
  }
  for (const {match,slot} of slots) {
    const id = match['team'+slot+'Id'];
    if (entrants.has(id)) throw new Error(`${match.sheetLabel} repeats opening team ${match['team'+slot+'Name']}.`);
    entrants.add(id);
  }
  const checked = resolvePlayoffProgression(bracket);
  if (checked.errors.length) throw new Error(checked.errors.join(' '));
  const places = playoffPlacements({playoffBracket:checked.bracket});
  if (entrants.size !== teams.length || places.size !== entrants.size || [...entrants].some(id => !places.has(id))) {
    throw new Error('Every opening team must have exactly one finish.');
  }
  if (field.ChampionTeamId && places.get(field.ChampionTeamId)?.first !== 1) {
    throw new Error('The grand final disagrees with the saved season champion.');
  }
  return checked.bracket;
}

function requireSameFive(db, matchId, teamId, referenceMatchId, referenceTeamId = teamId) {
  const players = db.prepare(`SELECT DISTINCT PlayerId FROM MatchTeamPlayer
    WHERE MatchId=? AND TeamId=? AND PlayerId>0 ORDER BY PlayerId`).pluck();
  const actual = players.all(matchId,teamId), known = players.all(referenceMatchId,referenceTeamId);
  if (actual.length !== 5 || known.length !== 5 || actual.some((p,i)=>p !== known[i])) {
    throw new Error(`The five players for ${matchId} must match game ${referenceMatchId}.`);
  }
}

// An untagged losing side can be identified for one comparison by matching
// all five players to a tagged game against the same opponent in this league.
function identifyUntaggedLosers(db, rows, ids, entries) {
  if (!entries) return;
  const games = new Map(rows.map(row=>[row.MatchId,row]));
  for (const [id,{teamId,referenceMatchId}] of Object.entries(entries)) {
    const row = games.get(Number(id)), reference = games.get(referenceMatchId);
    const side = row?.TeamRad === 0 ? 'TeamRad' : 'TeamDire';
    const opponent = row?.[side === 'TeamRad' ? 'TeamDire' : 'TeamRad'];
    const tagged = [reference?.TeamRad,reference?.TeamDire];
    if (row?.[side] !== 0 || !ids.has(teamId) || !ids.has(opponent) || teamId === opponent
      || row.WinnerId !== opponent || !tagged.includes(teamId) || !tagged.includes(opponent)) {
      throw new Error(`Check the untagged side and reference game for ${id}.`);
    }
    requireSameFive(db,row.MatchId,0,referenceMatchId,teamId);
    row[side] = teamId;
  }
}

// Only the named series may use these games. Both lineups must match earlier
// playoff games in the target season, even when team IDs span many seasons.
function misfiledGames(db, match, entry, rows, mapping, used) {
  const {leagueId,matchIds,referenceMatchIds} = entry;
  const teams = [match.team1Id,match.team2Id];
  const fail = () => { throw new Error(`Recheck the misfiled games for ${match.sheetLabel}.`); };
  if (!Number.isSafeInteger(leagueId) || leagueId === mapping.leagueId || !mapping.firstPlayoffMatchId
    || !Array.isArray(matchIds) || matchIds.length !== match.team1Score + match.team2Score
    || !Array.isArray(referenceMatchIds) || referenceMatchIds.length !== 2) fail();
  for (const [i,teamId] of teams.entries()) {
    const ref = rows.find(r=>r.MatchId === referenceMatchIds[i]);
    if (!ref || ref.MatchId < mapping.firstPlayoffMatchId || ref.MatchId >= matchIds[0]
      || ![ref.TeamRad,ref.TeamDire].includes(teamId)) fail();
  }
  const lookup = db.prepare(`SELECT m.MatchId,m.TeamRad,m.TeamDire,m.WinnerId
    FROM MatchLeague l JOIN MatchTeam m USING(MatchId) WHERE l.LeagueId=? AND m.MatchId=?`);
  return matchIds.map((id,i)=>{
    const row = lookup.get(leagueId,id);
    if (!row || row.MatchId !== id || used.has(id) || (i && id <= matchIds[i-1]) || id > rows[0].MatchId
      || !teams.every(teamId=>[row.TeamRad,row.TeamDire].includes(teamId))) fail();
    for (const [slot,teamId] of teams.entries()) requireSameFive(db,id,teamId,referenceMatchIds[slot]);
    used.add(id);
    return row;
  }).reverse();
}

// Check the most recent games for each pairing, consuming rematches from the
// final backwards. These IDs are evidence only. Never relink matches or teams.
export function checkRecordedGames(db, field, bracket, mapping) {
  const matches = playoffMatches(bracket);
  const ids = new Set(matches.flatMap(m => [m.team1Id,m.team2Id]));
  const aliases = new Map();
  for (const [key,values] of Object.entries(mapping?.alternateIds || {})) {
    const id = Number(key);
    if (!ids.has(id) || !Array.isArray(values)) throw new Error(`Invalid alternate team mapping for ${key}.`);
    for (const other of values) {
      if (aliases.has(other) || ids.has(other) || !field.teams.some(t => t.TeamId === other)) {
        throw new Error(`Invalid or conflicting alternate team ID ${other}.`);
      }
      aliases.set(other,id);
    }
  }
  const canonical = id => aliases.get(id) ?? id;
  const pair = (a,b) => [Math.min(a,b),Math.max(a,b)].join(':');
  const excluded = new Map(Object.entries(mapping?.excludedGames || {}));
  const sheetScores = new Map(Object.entries(mapping?.sheetScores || {}));
  const provisional = new Map(Object.entries(mapping?.provisionalScores || {}));
  const misfiled = new Map(Object.entries(mapping?.misfiledSeries || {})), used = new Set();
  const games = new Map();
  const rows = db.prepare(`SELECT m.MatchId,m.TeamRad,m.TeamDire,m.WinnerId
      FROM MatchLeague l JOIN MatchTeam m USING(MatchId) WHERE l.LeagueId=? ORDER BY m.MatchId DESC`).all(field.LeagueId);
  const start = mapping?.firstPlayoffMatchId;
  if (start != null && !rows.some(row => row.MatchId === start)) throw new Error('First playoff game must belong to this league.');
  const end = mapping?.lastRecordedMatchId;
  if (end != null && (!start || rows[0]?.MatchId !== end || !field.ChampionTeamId)) {
    throw new Error('Recheck the end of the game archive and the saved season champion.');
  }
  identifyUntaggedLosers(db,rows,ids,mapping?.untaggedLosers);
  for (const row of rows) {
    if (start != null && row.MatchId < start) break;
    const matchId = String(row.MatchId);
    if (excluded.has(matchId)) {
      if (!ids.has(canonical(row.TeamRad)) || !ids.has(canonical(row.TeamDire)) || !excluded.get(matchId)?.trim()) {
        throw new Error(`Check the participants and reason for excluding game ${matchId}.`);
      }
      excluded.delete(matchId);
      continue;
    }
    const key = pair(canonical(row.TeamRad),canonical(row.TeamDire));
    if (!games.has(key)) games.set(key,[]);
    games.get(key).push(row);
  }
  if (excluded.size) throw new Error('Excluded game IDs must belong to this league.');
  // Some seasons continued on a second league ticket outside the local
  // database. Keep the public match snapshot separate from the local games.
  const supplemental = new Map();
  let previous = end;
  for (const {match_id:MatchId,radiant_team_id:TeamRad,dire_team_id:TeamDire,radiant_win} of mapping?.supplementalGames || []) {
    if (!end || !Number.isSafeInteger(mapping.supplementalLeagueId) || mapping.supplementalLeagueId <= 0
      || mapping.supplementalLeagueId === field.LeagueId || !Number.isSafeInteger(MatchId) || MatchId <= previous
      || !ids.has(TeamRad) || !ids.has(TeamDire) || TeamRad === TeamDire || typeof radiant_win !== 'boolean'
      || db.prepare('SELECT 1 FROM MatchLeague WHERE MatchId=?').get(MatchId)) {
      throw new Error(`Recheck supplemental game ${MatchId}.`);
    }
    previous = MatchId;
    const key = pair(TeamRad,TeamDire);
    if (!supplemental.has(key)) supplemental.set(key,[]);
    supplemental.get(key).unshift({MatchId,TeamRad,TeamDire,WinnerId:radiant_win ? TeamRad : TeamDire});
  }
  const checks = [];
  for (const m of matches.reverse()) {
    // For an archive ending in round one, reserve all games for the openers.
    // A later rematch on the sheet must not consume its earlier pairing.
    const beyondArchive = end != null && (m.round > 1 || m.bracket === 'grand');
    const candidates = (beyondArchive ? supplemental : games).get(pair(m.team1Id,m.team2Id)) || [];
    const evidence = sheetScores.get(m.sheetLabel);
    const external = misfiled.get(m.sheetLabel);
    if (external) {
      if (candidates.length || evidence) throw new Error(`Conflicting evidence for ${m.sheetLabel}.`);
      candidates.push(...misfiledGames(db,m,external,rows,mapping,used));
      misfiled.delete(m.sheetLabel);
    }
    // Include any additional game named in the review, so a sheet sweep
    // cannot appear verified just because the last two games were wins.
    const taken = candidates.splice(0,Math.max(m.team1Score+m.team2Score,evidence?.matchIds?.length || 0));
    const wins = id => taken.filter(row => canonical(row.WinnerId) === id && [row.TeamRad,row.TeamDire].includes(row.WinnerId)).length;
    const matchIds = taken.map(row=>row.MatchId).reverse();
    const a = wins(m.team1Id), b = wins(m.team2Id);
    const check = {label:m.sheetLabel, matchIds, ok:a === m.team1Score && b === m.team2Score};
    if (external) check.recordedLeagueId = external.leagueId;
    else if (beyondArchive && taken.length) check.supplementalLeagueId = mapping.supplementalLeagueId;
    // A provisional score must still match every known game for this pair.
    // Recheck it if the archive gains another game or the winner changes.
    if (provisional.has(m.sheetLabel)) {
      const review = provisional.get(m.sheetLabel);
      if (!check.ok || candidates.length || !review?.note?.trim() || !Array.isArray(review.matchIds)
        || review.matchIds.length !== matchIds.length || !matchIds.every((id,i)=>review.matchIds[i] === id)) {
        throw new Error(`Recheck the provisional score for ${m.sheetLabel}.`);
      }
      check.provisionalNote = review.note;
      provisional.delete(m.sheetLabel);
    }
    if (sheetScores.has(m.sheetLabel)) {
      const [winsForWinner,winsForLoser] = m.team1Score > m.team2Score ? [a,b] : [b,a];
      const target = (m.bestOf+1)/2, losses = Math.min(m.team1Score,m.team2Score);
      const missingWin = winsForWinner === target-1 && winsForLoser === losses;
      const extraLoss = winsForWinner === target && winsForLoser === losses+1 && winsForLoser < target;
      // An unplayed or unrecorded opening sweep needs both IDs pinned to
      // the photo and a verified appearance by the winner in the next round.
      const next = matches.find(game=>game.id === m.winnerTo);
      const pinned = evidence?.teamIds?.length === 2 && evidence.teamIds[0] === m.team1Id && evidence.teamIds[1] === m.team2Id;
      const sheetOnly = !taken.length && pinned && m.round === 1 && losses === 0
        && checks.some(check=>check.label === next?.sheetLabel && check.ok);
      const afterArchive = beyondArchive && !taken.length && pinned;
      const partial = winsForWinner > 0 && (missingWin || extraLoss);
      if (!m.winnerTo || a+b !== taken.length || !(partial || sheetOnly || afterArchive)
        || !evidence?.note?.trim() || !Array.isArray(evidence.matchIds)
        || evidence.matchIds.length !== matchIds.length || !matchIds.every((id,i)=>id === evidence.matchIds[i])
        || evidence.score?.length !== 2 || evidence.score[0] !== m.team1Score || evidence.score[1] !== m.team2Score) {
        throw new Error(`Recheck the sheet score and supporting games for ${m.sheetLabel}.`);
      }
      check.sheetNote = evidence.note;
      sheetScores.delete(m.sheetLabel);
    }
    checks.push(check);
  }
  if (sheetScores.size) throw new Error('Unknown sheet score label.');
  if (provisional.size) throw new Error('Unknown provisional score label.');
  if (misfiled.size) throw new Error('Unknown misfiled series label.');
  if (end != null) {
    if ([...supplemental.values()].some(g=>g.length)) throw new Error('Check unmatched supplemental games.');
    const opening = matches.filter(m=>m.round===1 && m.bracket!=='grand').map(m=>checks.find(c=>c.label===m.sheetLabel));
    if (!opening.every(c=>c.ok) || !opening.some(c=>c.matchIds.includes(end)) || [...games.values()].some(g=>g.length)) {
      throw new Error('The archive must verify every opener and end in the opening round.');
    }
  }
  return checks.reverse();
}

const unresolved = check => !check.ok && !check.sheetNote;

export function legacyPlayoffReport(db, leagueId, text, mapping, apply = false) {
  function run() {
    const field = legacyField(db, leagueId, {allowSaved:!apply});
    const bracket = buildLegacyBracket(field,text,mapping);
    const checks = checkRecordedGames(db,field,bracket,mapping);
    const places = playoffPlacements({playoffBracket:bracket});
    const sources = new Map();
    for (const game of playoffMatches(bracket)) {
      if (game.loserTo) continue;
      const {winnerSlot,loserSlot} = playoffResult(game);
      sources.set(game['team'+loserSlot+'Id'],game.sheetLabel);
      if (game.bracket === 'grand') sources.set(game['team'+winnerSlot+'Id'],game.sheetLabel);
    }
    const standings = field.teams.filter(t=>places.has(t.TeamId)).map(t=>({...t,...places.get(t.TeamId),source:sources.get(t.TeamId)}))
      .sort((a,b)=>a.first-b.first);
    const placements = placementTemplate({...field, teams:standings});
    checkPlacements(field, placements);
    for (const game of playoffMatches(bracket)) {
      const check = checks.find(c=>c.label === game.sheetLabel);
      if (check.sheetNote) game.sheetNote = check.sheetNote;
      if (check.provisionalNote) game.provisionalNote = check.provisionalNote;
    }
    if (apply) {
      if (checks.some(unresolved)) throw new Error('Resolve the recorded game discrepancies before importing.');
      if (!db.prepare("SELECT 1 FROM LeagueSeasons WHERE ExternalLeagueId=? AND Status='ended'").get(leagueId)
        || db.prepare('SELECT 1 FROM PlayoffSeeding WHERE LeagueId=?').get(leagueId)
        || db.prepare('SELECT 1 FROM PlayoffBracket WHERE LeagueId=?').get(leagueId)) {
        throw new Error('Import requires a completed season with no bracket or seeding records.');
      }
      db.prepare('INSERT INTO PlayoffBracket (LeagueId,PlayoffStructure) VALUES (?,?)').run(leagueId, JSON.stringify(bracket));
    }
    return {bracket,standings,checks,placements};
  }
  return apply ? db.transaction(run).immediate() : run();
}

function main([action,id,file,...options]) {
  const mapFile = options[0]?.endsWith('.json') ? options.shift() : null;
  const exportPath = action === 'preview' && options[0] === '--placements' && options[1]?.endsWith('.tsv') ? options[1] : null;
  if (!['preview','import'].includes(action) || !/^[1-9]\d*$/.test(id) || !file?.endsWith('.tsv') || options.length !== (exportPath ? 2 : 0)) {
    throw new Error('Usage: node scripts/legacy/playoffBracket.js preview|import LEAGUE_ID SHEET.tsv [TEAM_MAP.json] [--placements OUTPUT.tsv]');
  }
  const apply = action === 'import';
  const db = new Database(fileURLToPath(new URL('../../db/LadsData.db',import.meta.url)),{readonly:!apply,fileMustExist:true});
  try {
    const mapping = mapFile ? JSON.parse(readFileSync(mapFile,'utf8')) : undefined;
    const {standings,checks,placements} = legacyPlayoffReport(db,Number(id),readFileSync(file,'utf8'),mapping,apply);
    console.table(standings);
    const issues = checks.filter(unresolved);
    const count = checks.reduce((n,c)=>n+c.matchIds.length,0);
    console.log(`${checks.filter(c=>c.ok).length}/${checks.length} scorelines match recent head-to-head games (${count} games). ${apply?'Bracket saved.':'No database changes.'}`);
    for (const [id,note] of Object.entries(mapping?.excludedGames || {})) console.log(`Excluded game ${id} · ${note}`);
    for (const c of checks) if (c.sheetNote) console.log(`${c.label} · Sheet score · ${c.sheetNote}`);
    for (const c of checks) if (c.provisionalNote) console.log(`${c.label} · Provisional score · ${c.provisionalNote}`);
    for (const c of checks) if (c.recordedLeagueId) console.log(`${c.label} · Both lineups matched games recorded under league ${c.recordedLeagueId} · ${c.matchIds.join(', ')}`);
    for (const c of checks) if (c.supplementalLeagueId) console.log(`${c.label} · Public match records from league ${c.supplementalLeagueId} · ${c.matchIds.join(', ')}`);
    if (issues.length) {
      console.table(issues);
      process.exitCode = 1;
    } else if (exportPath) writeFileSync(exportPath,placements,{flag:'wx'});
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
