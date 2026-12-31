import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initializeLegacyRosters, legacyTeamRoster, reviewLegacyRosters, correctLegacyRoster,
} from '../config/legacyTeamRosters.js';
import { playerPlacements } from '../config/playerPlacements.js';
import { playoffFixture } from './helpers/playoffFixture.js';

function fixture(t) {
  const { db, bracket, close } = playoffFixture();
  t.after(close);
  Object.assign(bracket.lowerBracket[0].matches[0], {team1Id:5, team2Id:8, team1Score:2, team2Score:0});
  db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify(bracket));
  db.exec(`
    CREATE TABLE IF NOT EXISTS LeagueTeamNames (LeagueId INTEGER, TeamId INTEGER, DisplayName TEXT);
    INSERT INTO LeagueTeamNames VALUES (100,8,'Season Eight');
    INSERT INTO LeagueSeasons (SeasonId,LeagueName,Status,ExternalLeagueId,CreatedAt,UpdatedAt)
      VALUES (1,'Season A','ended',100,'now','now');
    INSERT INTO HeroInfo VALUES (1,'Hero');
  `);
  const match = (id, team, players) => {
    db.prepare('INSERT INTO MatchLeague VALUES (?,100,NULL)').run(id);
    db.prepare('INSERT INTO MatchTeam (MatchId,TeamRad,TeamDire,WinnerId,SeriesId) VALUES (?,?,1,1,0)').run(id,team);
    for (const player of players) {
      db.prepare('INSERT OR IGNORE INTO PlayerInfo (PlayerId,PlayerName) VALUES (?,?)').run(player,'P'+player);
      db.prepare('INSERT INTO MatchTeamPlayer (MatchId,PlayerId,TeamId) VALUES (?,?,?)').run(id,player,team);
      db.prepare(`INSERT INTO MatchPlayer (MatchId,PlayerId,HeroId,Kills,Deaths,Assists,Lasthits,GPM,XPM)
        VALUES (?,?,1,0,0,0,0,0,0)`).run(id,player);
    }
  };
  match(101,8,[11,12,13,14,15]);
  match(102,8,[11,12,13,14,16]);
  match(103,8,[11,12,13,14,17]);
  match(104,5,[11,21,22,23,24]);
  match(105,4,[31,32,33,34,0]);
  db.exec(`INSERT INTO MatchTeamPlayer (MatchId,PlayerId,TeamId) VALUES
    (101,15,8),(101,15,8),(102,16,1),(103,99,8),(103,11,3)`);
  return {db, match};
}

const signup = `INSERT INTO SeasonTeams (TeamSubmissionId,SeasonId,TeamName,ExternalTeamId,SubmittedAt,UpdatedAt)
    VALUES (80,1,'Eighth',8,'now','now');
  INSERT INTO TeamRosterPlayers VALUES (80,15,0,'now')`;
const champion = `UPDATE LeagueSeasons SET ChampionTeamId=8;
  INSERT INTO ChampionshipRosterPlayers VALUES (1,8,15,0,'now'),(1,8,11,1,'now'),
    (1,8,12,2,'now'),(1,8,13,3,'now'),(1,8,14,4,'now')`;

test('snapshot ranks distinct valid appearances, breaks ties consistently and survives new games', t => {
  const {db,match} = fixture(t);
  assert.equal(initializeLegacyRosters(db),2);
  const roster = legacyTeamRoster(db,8,'all');
  assert.equal(roster.TeamName,'Season Eight');
  assert.equal(roster.Source,'generated');
  assert.deepEqual(roster.players.map(p=>p.PlayerId),[11,12,13,14,17]);
  assert.equal(legacyTeamRoster(db,8,200),null);
  assert.equal(legacyTeamRoster(db,4,100),null);
  const team = reviewLegacyRosters(db,1).find(row=>row.TeamId===8);
  assert.deepEqual(team.players.map(p=>[p.PlayerId,p.Games]),[[11,3],[12,3],[13,3],[14,3],[17,1],[15,1]]);
  assert.deepEqual(team.players[0].otherTeams,['Team 5']);
  assert.equal(playerPlacements(db,17)[0].estimatedRoster,true);
  assert.equal(playerPlacements(db,17)[0].first,7);
  assert.deepEqual(playerPlacements(db,15),[]);
  match(106,8,[11,12,13,14,15]);
  assert.equal(initializeLegacyRosters(db),0);
  assert.deepEqual(legacyTeamRoster(db,8,100),roster);
  assert.equal(db.prepare('SELECT COUNT(*) FROM TeamRosterPlayers').pluck().get(),0);
});

test('a finalized signup anywhere in the season suppresses all estimates, even after generation', t => {
  const {db} = fixture(t);
  initializeLegacyRosters(db);
  db.exec(signup);
  assert.equal(legacyTeamRoster(db,5,100),null);
  assert.deepEqual(reviewLegacyRosters(db,1),[]);
  assert.deepEqual(playerPlacements(db,17),[]);
  assert.equal(playerPlacements(db,15)[0].first,7);
  assert.throws(()=>correctLegacyRoster(db,1,5,{playerIds:[11,21,22,23,24],revision:1}),/separately/);
  const official = fixture(t).db;
  official.exec(signup);
  assert.equal(initializeLegacyRosters(official),0);
  const active = fixture(t).db;
  active.exec("UPDATE LeagueSeasons SET Status='active'");
  assert.equal(initializeLegacyRosters(active),0);
});

test('confirmed champions are protected both before and after the snapshot', t => {
  for (const before of [true,false]) {
    const {db} = fixture(t);
    if (before) db.exec(champion);
    assert.equal(initializeLegacyRosters(db),before ? 1 : 2);
    if (!before) db.exec(champion);
    const roster = legacyTeamRoster(db,8,100);
    assert.equal(roster.Source,'championship');
    assert.deepEqual(roster.players.map(p=>p.PlayerId),[15,11,12,13,14]);
    assert.deepEqual(playerPlacements(db,17),[]);
    assert.throws(()=>correctLegacyRoster(db,1,8,{playerIds:[11,12,13,14,17],revision:1}),/separately/);
  }
});

test('only five eligible players can be saved and placements follow the reviewed roster immediately', t => {
  const {db} = fixture(t);
  initializeLegacyRosters(db);
  const audit = [];
  const save = playerIds => correctLegacyRoster(db,1,8,{playerIds,revision:1},(...args)=>audit.push(args));
  assert.throws(()=>save([11,12,13,14]),/five different/);
  assert.throws(()=>save([11,12,13,14,14]),/five different/);
  assert.throws(()=>save([11,12,13,14,21]),/must have played/);
  const playerIds = [11,12,13,14,15];
  assert.throws(()=>correctLegacyRoster(db,1,8,{playerIds,revision:1},()=>{throw Error('audit failed');}),/audit failed/);
  assert.equal(legacyTeamRoster(db,8,100).Source,'generated');
  save(playerIds);
  assert.throws(()=>save(playerIds),/roster changed/);
  assert.equal(audit.length,1);
  assert.equal(initializeLegacyRosters(db),0);
  const roster = legacyTeamRoster(db,8,100);
  assert.equal(roster.Source,'corrected');
  assert.deepEqual(roster.players.map(p=>p.PlayerId),playerIds);
  assert.deepEqual(playerPlacements(db,17),[]);
  assert.deepEqual(playerPlacements(db,15),[{
    LeagueId:100, LeagueName:'Season A', TeamId:8, TeamName:'Season Eight', status:'placed', first:7, last:8,
  }]);
});
