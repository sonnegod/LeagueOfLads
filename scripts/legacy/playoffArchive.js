import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import Database from 'better-sqlite3';
import { legacyPlayoffReport } from './playoffBracket.js';

// Keep new drafts out of the batch until their transcriptions have been reviewed.
const seasons = [5,6,7,8,9,10,11,12,13,14,15,16,17,18];

export function playoffArchive(db, action, selected = seasons) {
  if (!['preview','import'].includes(action)) throw new Error('Choose preview or import.');
  const apply = action === 'import';
  const saved = db.prepare('SELECT PlayoffStructure FROM PlayoffBracket WHERE LeagueId=?');
  const eligible = db.prepare(`SELECT 1 FROM LeagueSeasons WHERE ExternalLeagueId=? AND Status='ended'
    AND NOT EXISTS (SELECT 1 FROM PlayoffSeeding WHERE LeagueId=ExternalLeagueId)`);
  function processSeason(season) {
    if (!seasons.includes(season)) throw new Error('Unknown season.');
    const read = suffix => readFileSync(new URL(`./brackets/season${season}${suffix}`,import.meta.url),'utf8');
    const mapping = JSON.parse(read('.json'));
    const {leagueId} = mapping;
    if (!eligible.get(leagueId)) throw new Error('Expected a completed season with no seeding records.');
    const existing = saved.get(leagueId);
    const report = legacyPlayoffReport(db,leagueId,read('.tsv'),mapping,apply && !existing);
    const {checks,bracket,standings,placements} = report;
    if (checks.some(check => !check.ok && !check.sheetNote)) throw new Error('Unresolved game discrepancies.');
    const games = checks.flatMap(check => check.matchIds);
    if (games.length !== new Set(games).size) throw new Error('A recorded game is used twice.');
    if (placements.trimEnd() !== read('-placements.tsv').replaceAll('\r','').trimEnd()) {
      throw new Error('Bracket finishes differ from the reviewed placement file.');
    }
    if (existing && !isDeepStrictEqual(JSON.parse(existing.PlayoffStructure),bracket)) {
      throw new Error('A different bracket is already saved. No replacement allowed.');
    }
    return {season,leagueId,series:checks.length,teams:standings.length,games:games.length,
      sheetScores:checks.filter(check=>check.sheetNote).length,provisional:checks.filter(check=>check.provisionalNote).length,
      status:existing?'unchanged':apply?'imported':'ready'};
  }
  // Single-season imports use savepoints under this transaction. A failure
  // anywhere, even the final placement comparison, rolls the whole batch back.
  const run = db.transaction(() => selected.map(season => {
    try { return processSeason(season); }
    catch (error) { throw new Error(`Season ${season} · ${error.message}`,{cause:error}); }
  }));
  return apply ? run.immediate() : run.deferred();
}

function main(args) {
  if (args.length !== 1 || !['preview','import'].includes(args[0])) {
    throw new Error('Usage: node scripts/legacy/playoffArchive.js preview|import');
  }
  const [action] = args;
  const db = new Database(fileURLToPath(new URL('../../db/LadsData.db',import.meta.url)),
    {readonly:action==='preview',fileMustExist:true});
  try {
    const rows = playoffArchive(db,action);
    console.table(rows);
    const total = key => rows.reduce((sum,row) => sum+row[key],0);
    const imported = rows.filter(row=>row.status==='imported').length;
    console.log(`${total('series')} series · ${total('teams')} team placements · ${total('games')} games checked. `+
      (imported ? `${imported} brackets imported.` : 'No database changes.'));
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
