import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { legacyField, placementTemplate, checkPlacements } from '../scripts/legacy/playoffPlacements.js';

const field = { LeagueId: 10, ChampionTeamId: 1,
  teams: [1,2,3,4,5,6].map(TeamId => ({TeamId,TeamName:`Team ${TeamId}`})) };
const sheet = placementTemplate(field)
  .replace('Team 1\t\t\t','Team 1\t1\t\tFinal!A1')
  .replace('Team 2\t\t\t','Team 2\t2\t\tFinal!B1')
  .replace('Team 3\t\t\t','Team 3\t3\t4\tSemis!A1')
  .replace('Team 4\t\t\t','Team 4\t3\t4\tSemis!B1');

test('a reviewed TSV keeps tied finishes and references, skipping teams without placements', () => {
  const rows = checkPlacements(field, '\uFEFF'+sheet.replaceAll('\n','\r\n'));
  assert.deepEqual(rows.map(r => [r.teamId,r.first,r.last]),[[1,1,1],[2,2,2],[3,3,4],[4,3,4]]);
  assert.equal(rows[3].source,'Semis!B1');
});

test('the preview flags identity errors, missing places, inconsistent ties and championship conflicts', () => {
  assert.throws(()=>checkPlacements(field,sheet.replace('10\t2','10\t1')),/repeats/);
  assert.throws(()=>checkPlacements(field,sheet.replace('10\t2','11\t2')),/matching/);
  assert.throws(()=>checkPlacements(field,sheet.replace('10\t2','10\t90')),/matching/);
  assert.throws(()=>checkPlacements(field,sheet.replace('2\t\tFinal!B1','\t\t')),/overlapping/);
  assert.throws(()=>checkPlacements(field,sheet.replace('3\t4\tSemis!B1','\t\t')),/Expected 2/);
  assert.throws(()=>checkPlacements({...field,ChampionTeamId:3},sheet),/champion/);
});

test('templates use distinct known teams from both sides and exclude active or bracketed seasons', t => {
  const db = new Database(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE LeagueInfo(LeagueId,LeagueName,Active);
    CREATE TABLE LeagueSeasons(ExternalLeagueId,ChampionTeamId);
    CREATE TABLE PlayoffBracket(LeagueId,PlayoffStructure);
    CREATE TABLE TeamInfo(TeamId,TeamName);
    CREATE TABLE LeagueTeamNames(LeagueId,TeamId,DisplayName);
    CREATE TABLE MatchTeam(MatchId,TeamRad,TeamDire);
    CREATE TABLE MatchLeague(MatchId,LeagueId);
    INSERT INTO LeagueInfo VALUES(1,'Old',0),(2,'Published',0),(3,'Active',1);
    INSERT INTO PlayoffBracket VALUES(2,'{}');
    INSERT INTO TeamInfo VALUES(7,'Old Name'),(8,'=Formula');
    INSERT INTO LeagueTeamNames VALUES(1,7,'Alias');
    INSERT INTO MatchTeam VALUES(10,7,8),(11,0,7),(12,8,9);
    INSERT INTO MatchLeague VALUES(10,1),(11,1),(12,2);
  `);
  const legacy = legacyField(db,1);
  assert.equal(legacy.teams.length,2);
  assert.match(placementTemplate(legacy),/1\t7\tAlias/);
  assert.match(placementTemplate(legacy),/1\t8\t'=Formula/);
  assert.throws(()=>legacyField(db,2),/inactive season/);
  assert.throws(()=>legacyField(db,3),/inactive season/);
});
