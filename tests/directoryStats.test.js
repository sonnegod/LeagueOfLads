import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {playerCards,playerSeasonTeams,teamCards} from '../config/directoryStats.js';

function fixture(t) {
  const db = new Database(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE LeagueInfo(LeagueId INTEGER,LeagueName TEXT);
    CREATE TABLE MatchLeague(MatchId INTEGER,LeagueId INTEGER);
    CREATE TABLE TeamInfo(TeamId INTEGER,TeamName TEXT);
    CREATE TABLE LeagueTeamNames(TeamId INTEGER,LeagueId INTEGER,DisplayName TEXT);
    CREATE TABLE MatchTeam(MatchId INTEGER,TeamRad INTEGER,TeamDire INTEGER,WinnerId INTEGER);
    CREATE TABLE PlayerInfo(PlayerId INTEGER,PlayerName TEXT);
    CREATE TABLE MatchTeamPlayer(MatchId INTEGER,PlayerId INTEGER,TeamId INTEGER);
    CREATE TABLE MatchPlayer(MatchId INTEGER,PlayerId INTEGER,HeroId INTEGER,Winner INTEGER,Kills INTEGER,Deaths INTEGER,Assists INTEGER);
    INSERT INTO LeagueInfo VALUES(1,'Season 1'),(2,'Season 2');
    INSERT INTO MatchLeague VALUES(1,1),(2,1),(3,1),(4,1),(5,2),(6,2);
    INSERT INTO TeamInfo VALUES(10,'Alpha'),(20,'Bravo');
    INSERT INTO LeagueTeamNames VALUES(10,2,'Alpha Two');
    INSERT INTO MatchTeam VALUES(1,10,20,10),(2,20,10,20),(3,10,20,10),(4,10,20,10),(5,20,10,10),(6,10,20,-1);
    INSERT INTO PlayerInfo VALUES(7,'Pat'),(8,'Sam');
    INSERT INTO MatchTeamPlayer VALUES(1,7,20),(5,7,10),(6,7,10),(2,8,20);
    INSERT INTO MatchPlayer VALUES(1,7,3,1,3,2,1),(2,7,3,0,1,1,2),(3,7,3,1,4,1,2),
      (4,7,4,1,3,1,1),(5,7,4,1,3,0,1),(6,7,4,0,2,0,1),(2,8,0,0,1,1,1);
  `);
  return db;
}

test('player cards scope KDA, wins and recent results to the selected season',t=>{
  const db = fixture(t);
  const [pat,sam] = playerCards(db);
  assert.equal(pat.GamesPlayed,6);
  assert.equal(pat.Wins,4);
  assert.equal(pat.WinPercentage,66.67);
  assert.equal(pat.KDA,4.8);
  assert.equal(pat.PlayerName,'Pat');
  assert.deepEqual(pat.recent.map(game=>game.id),[2,3,4,5,6]);
  assert.equal(sam.PlayerName,'Sam');
  const filtered = playerCards(db,'2');
  assert.equal(filtered.length,1);
  assert.equal(filtered[0].KDA,7);
  assert.deepEqual(filtered[0].recent,[{id:5,won:1},{id:6,won:0}]);
});

test('player details show only teams played for in the chosen season, using season names',t=>{
  const db = fixture(t);
  assert.deepEqual(playerSeasonTeams(db,'7','2'),[{TeamId:10,TeamName:'Alpha Two',GamesPlayed:2,WinPercentage:50}]);
  assert.deepEqual(playerSeasonTeams(db,'7','1'),[{TeamId:20,TeamName:'Bravo',GamesPlayed:1,WinPercentage:100}]);
  assert.deepEqual(playerSeasonTeams(db,'8','2'),[]);
});

test('team cards combine both sides under the latest display name and preserve unknown results',t=>{
  const db = fixture(t);
  const teams = teamCards(db,'all');
  assert.equal(teams.length,2);
  const alpha = teams.find(team=>team.TeamId===10);
  assert.equal(alpha.TeamName,'Alpha Two');
  assert.equal(alpha.Leagues,2);
  assert.equal(alpha.LeagueName,'Season 2');
  assert.equal(alpha.GamesPlayed,6);
  assert.equal(alpha.Wins,4);
  assert.equal(alpha.Unresolved,1);
  assert.deepEqual(alpha.recent.map(game=>game.won),[0,1,1,1,null]);
  const first = teamCards(db,'1').find(team=>team.TeamId===10);
  assert.equal(first.TeamName,'Alpha');
  assert.equal(first.WinPercentage,75);
  assert.equal(first.recent.length,4);
  assert.deepEqual(teamCards(db,'3'),[]);
});

test('a game with the same placeholder team on both sides is listed once',t=>{
  const db = fixture(t);
  db.exec(`INSERT INTO TeamInfo VALUES(0,'Unknown');
    INSERT INTO MatchLeague VALUES(7,1);
    INSERT INTO MatchTeam VALUES(7,0,0,-1);`);
  const team = teamCards(db).find(row=>row.TeamId===0);
  assert.equal(team.GamesPlayed,1);
  assert.equal(team.Unresolved,1);
  assert.deepEqual(team.recent,[{id:7,won:null}]);
});
