import assert from 'node:assert/strict';
import test from 'node:test';
import { playerPlacements, playoffPlacements } from '../config/playerPlacements.js';
import { generatePlayoffBracket } from '../shared/playoffBracket.js';
import { playoffFixture } from './helpers/playoffFixture.js';

const score = (match, team1Id, team2Id, team1Score, team2Score) =>
  Object.assign(match, { team1Id, team2Id, team1Score, team2Score });

test('equal and larger lower brackets tie eliminated teams and leave upper losses and open matches unplaced', () => {
  for (const count of [16, 24]) {
    const playoffBracket = generatePlayoffBracket(Array.from({ length: count }, (_, i) =>
      ({ Bracket: i < 8 ? 'upper' : 'lower' })));
    const rounds = playoffBracket.lowerBracket;
    score(playoffBracket.upperBracket[0].matches[0], 1, 2, 2, 0);
    score(rounds[0].matches[0], '9', '10', '1', '2');
    score(rounds[0].matches[1], 11, 12, 2, 0);
    score(rounds[0].matches[2], 13, 14, 1, 0);
    score(rounds.at(-1).matches[0], 3, 4, 0, 2);
    const places = playoffPlacements({ playoffBracket });
    assert.equal(places.size, 3);
    assert.deepEqual(places.get(9), { first: count === 16 ? 13 : 17, last: count });
    assert.deepEqual(places.get(12), places.get(9));
    assert.deepEqual(places.get(3), { first: 3, last: 3 });
  }
});

test('placements use official series updates, suppress disputed results and require a decided final', () => {
  const game = score({id:'lb'}, 12, 13, 2, 0);
  const final = score({id:'gf',bestOf:5}, 10, 11, 2, 1);
  const playoffBracket = { lowerBracket:[{matches:[game]}], grandFinals:[final] };
  const matchDetails = { lb:{seriesStatus:'needs_review'} };
  assert.equal(playoffPlacements({playoffBracket,matchDetails}).size, 0);
  matchDetails.lb = { team1Score:1, team2Score:2, seriesStatus:'completed' };
  matchDetails.gf = { team1Score:3, team2Score:1, seriesStatus:'completed' };
  const placed = playoffPlacements({playoffBracket,matchDetails});
  assert.deepEqual([...placed.keys()], [12,10,11]);
  assert.deepEqual(placed.get(11), { first:2, last:2 });
  delete final.bestOf;
  final.team1Score = '3';
  assert.equal(playoffPlacements({playoffBracket}).has(10), false);
  assert.equal(playoffPlacements({playoffBracket},11).has(10), false);
  assert.deepEqual(playoffPlacements({playoffBracket},10).get(10), {first:1,last:1});
});

test('a short score in an old finished bracket needs corroboration in the exact next slot', () => {
  const early = score({id:'early',winnerTo:'next',winnerToSlot:2},5,8,0,1);
  const next = score({id:'next'},7,8,2,0);
  const playoffBracket = {lowerBracket:[{matches:[early]},{matches:[next]}]};
  const matchDetails = { early:{bestOf:3} };
  const result = champion => playoffPlacements({playoffBracket,matchDetails},champion).get(5);
  assert.equal(result(null),undefined);
  assert.deepEqual(result(7),{first:4,last:4});
  early.winnerToSlot=1;
  assert.equal(result(7),undefined);
  early.winnerToSlot=2;
  next.team1Score=1;
  assert.equal(result(7),undefined);
  next.team1Score=2;
  matchDetails.early.seriesStatus='needs_review';
  assert.equal(result(7),undefined);
});

function fixture(t) {
  const f = playoffFixture();
  t.after(f.close);
  const {db,bracket} = f;
  const lower = bracket.lowerBracket[0].matches[0];
  score(lower,5,8,2,1);
  db.exec(`
    CREATE TABLE IF NOT EXISTS LeagueTeamNames (LeagueId INTEGER,TeamId INTEGER,DisplayName TEXT);
    INSERT INTO LeagueTeamNames VALUES (100,8,'Eighth in season');
    INSERT INTO PlayerInfo (PlayerId,PlayerName) VALUES (70,'Regular'),(71,'Stand-in'),(72,'No matches');
    INSERT INTO LeagueSeasons (SeasonId,LeagueName,Status,ExternalLeagueId,CreatedAt,UpdatedAt)
      VALUES (1,'Season A','active',100,'now','now');
    INSERT INTO SeasonTeams (TeamSubmissionId,SeasonId,TeamName,ExternalTeamId,SubmittedAt,UpdatedAt)
      VALUES (80,1,'Eighth',8,'now','now');
    INSERT INTO TeamRosterPlayers VALUES (80,70,0,'now'),(80,72,1,'now');
    INSERT INTO MatchLeague VALUES (500,100,NULL),(501,100,NULL);
    INSERT INTO MatchTeamPlayer (MatchId,PlayerId,TeamId) VALUES (500,70,8),(501,70,5),(500,71,8);
  `);
  db.prepare('INSERT INTO PlayoffBracket VALUES(100,?)').run(JSON.stringify(bracket));
  return f;
}

test('a player gets only their official season team, with no credit for stand-ins or unplayed seasons', t => {
  const {db,bracket} = fixture(t);
  assert.deepEqual(playerPlacements(db,'70'), [{
    LeagueId:100, LeagueName:'Season A', TeamId:8, TeamName:'Eighth in season',
    status:'placed', first:7, last:8,
  }]);
  assert.deepEqual(playerPlacements(db,71), []);
  assert.deepEqual(playerPlacements(db,72), []);
  bracket.lowerBracket[0].matches[0].team1Score=1;
  db.prepare('UPDATE PlayoffBracket SET PlayoffStructure=?').run(JSON.stringify(bracket));
  assert.equal(playerPlacements(db,70)[0].status,'in_progress');
  db.exec('DELETE FROM PlayoffBracket');
  assert.deepEqual(playerPlacements(db,70), []);
});

test('missing a playoff spot requires a finalized qualification result', t => {
  const {db,bracket} = fixture(t);
  bracket.lowerBracket[0].matches[0].team2Id=null;
  db.prepare('UPDATE PlayoffBracket SET PlayoffStructure=?').run(JSON.stringify(bracket));
  db.prepare('INSERT INTO LeagueQualificationStages VALUES(100,?,?,?,NULL)').run('{}',
    JSON.stringify({teams:[{TeamId:8, Qualification:'eliminated'}]}),'now');
  assert.deepEqual(playerPlacements(db,70),[]);
  db.exec("UPDATE LeagueQualificationStages SET FinalizedAtUtc='now'");
  assert.equal(playerPlacements(db,70)[0].status,'did_not_qualify');
});

test('a confirmed championship roster is used only when the season has no signup rosters', t => {
  const {db,bracket} = fixture(t);
  score(bracket.grandFinals[0],5,8,1,3);
  db.prepare('UPDATE PlayoffBracket SET PlayoffStructure=?').run(JSON.stringify(bracket));
  db.exec(`UPDATE LeagueSeasons SET Status='ended',ChampionTeamId=8;
    INSERT INTO ChampionshipRosterPlayers VALUES(1,8,71,0,'now')`);
  assert.deepEqual(playerPlacements(db,71),[]);
  db.exec('DELETE FROM TeamRosterPlayers');
  assert.deepEqual(playerPlacements(db,70),[]);
  assert.equal(playerPlacements(db,71)[0].first,1);
});
