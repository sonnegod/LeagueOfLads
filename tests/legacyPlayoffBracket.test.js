import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildLegacyBracket, checkRecordedGames, legacyPlayoffReport } from '../scripts/legacy/playoffBracket.js';
import { playoffArchive } from '../scripts/legacy/playoffArchive.js';
import { playoffMatches, resolvePlayoffProgression } from '../shared/playoffBracket.js';
import { readPlayoffBracket } from '../config/playoffBracketAdmin.js';
import { playoffPlacements } from '../config/playerPlacements.js';
import { playoffFixture } from './helpers/playoffFixture.js';

const file = name => readFileSync(new URL('../scripts/legacy/brackets/'+name,import.meta.url),'utf8').replaceAll('\r','');
const photo = file('season16.tsv');
const placements = file('season16-placements.tsv');
const mapping = JSON.parse(file('season16.json'));
const teamsFrom = text => text.trimEnd().split('\n').slice(1).map(line => {
  const [,id,TeamName] = line.split('\t');
  return {TeamId:Number(id),TeamName};
});
const field = {LeagueId:16960, ChampionTeamId:9517485, teams:[
  ...teamsFrom(placements),{TeamId:9309409,TeamName:'The Underdogs'},{TeamId:9263428,TeamName:"Nebula's In Paris"},
]};

const season14 = {LeagueId:15862, ChampionTeamId:6211373, teams:[
  ...teamsFrom(file('season14-placements.tsv')),
  {TeamId:6819490,TeamName:'NeXty'},{TeamId:9004974,TeamName:'KaranTanamo Bay'},
]};
const map14 = JSON.parse(file('season14.json'));
const season17 = {LeagueId:17636, ChampionTeamId:9652226, teams:[
  ...teamsFrom(file('season17-placements.tsv')),
  {TeamId:5916675,TeamName:'Brother Bears'},{TeamId:9381564,TeamName:'GOOD TWINK HUNTING'},
]};
const map17 = JSON.parse(file('season17.json'));
const season18 = {LeagueId:18089, ChampionTeamId:9395827, teams:[
  ...teamsFrom(file('season18-placements.tsv')),
  {TeamId:8392481,TeamName:'MR PURRS FAN CLUB!!!!'},{TeamId:9482230,TeamName:'Donald! Duck!'},
]};
const map18 = JSON.parse(file('season18.json'));

for (const [number,season,map] of [[14,season14,map14],[17,season17,map17],[18,season18,map18]]) {
  test(`Season ${number} has two lower rounds before the upper quarterfinal losers enter`, () => {
    const bracket = buildLegacyBracket(season,file(`season${number}.tsv`),map);
    assert.deepEqual(bracket.lowerBracket.map(r=>r.matches.length),[8,4,4,2,2,1,1]);
    assert.equal(playoffMatches(bracket).length,30);
    assert.equal(bracket.upperBracket[0].matches[0].loserTo,'lb-r3-m1');
    assert.deepEqual(resolvePlayoffProgression(bracket).errors,[]);
    const places = playoffPlacements({playoffBracket:bracket});
    assert.equal(places.size,24);
    for (const line of file(`season${number}-placements.tsv`).trimEnd().split('\n').slice(1)) {
      const [,id,,first,last] = line.split('\t');
      assert.deepEqual(places.get(Number(id)),{first:Number(first),last:Number(last || first)});
    }
  });
}

function recordGame(db,leagueId) {
  const match = db.prepare('INSERT INTO MatchTeam (MatchId,TeamRad,TeamDire,WinnerId,SeriesId) VALUES(?,?,?,?,0)');
  const league = db.prepare('INSERT INTO MatchLeague VALUES(?,?,NULL)');
  return (id,a,b,winner) => {
    match.run(id,a,b,winner);
    league.run(id,leagueId);
  };
}

test('Season 5 separates the incomplete semifinal from the four recorded grand final games', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  const season = {LeagueId:12300,ChampionTeamId:5079706,teams:teamsFrom(file('season5-placements.tsv'))};
  const map = JSON.parse(file('season5.json'));
  const bracket = buildLegacyBracket(season,file('season5.tsv'),map);
  assert.equal(playoffMatches(bracket).length,22);
  assert.deepEqual(resolvePlayoffProgression(bracket).errors,[]);
  const final = bracket.grandFinals[0];
  assert.deepEqual([final.team1Id,final.team2Id,final.bestOf,final.team1Score,final.team2Score],[5079706,7820664,5,3,1]);
  db.exec("INSERT INTO LeagueInfo VALUES(12300,'Season 5',0)");
  const game = recordGame(db,12300);
  game(5657110745,7999396,6819490,6819490);
  game(5658448985,7820664,7998857,7998857);
  game(5664131018,8075921,8095864,8095864);
  game(5664178283,8095864,8075921,8075921);
  game(5666652968,5079706,8105248,5079706);
  game(5666683145,0,5079706,5079706);
  const player = db.prepare('INSERT INTO MatchTeamPlayer(MatchId,TeamId,PlayerId) VALUES(?,?,?)');
  for (let id=1;id<=5;id++) {
    player.run(5666652968,8105248,id);
    player.run(5666683145,0,id);
  }
  game(5676361135,7820664,5079706,5079706);
  game(5726628290,7820664,5079706,7820664);
  game(5726677297,7820664,5079706,5079706);
  game(5726716886,5079706,7820664,5079706);
  game(5726755559,5079706,7820664,5079706);
  const check = () => checkRecordedGames(db,season,bracket,map);
  const checks = check();
  const series = label => checks.find(c=>c.label===label);
  assert.deepEqual(checks.filter(c=>c.sheetNote).map(c=>c.label),['UB1.1','UBSF2']);
  assert.deepEqual(series('UB1.3'),{label:'UB1.3',ok:true,matchIds:[5666652968,5666683145]});
  assert.deepEqual(series('UBSF2').matchIds,[5676361135]);
  assert.deepEqual(series('GF'),{label:'GF',ok:true,matchIds:[5726628290,5726677297,5726716886,5726755559]});
  game(5676361136,7820664,5079706,5079706);
  assert.throws(check,/Recheck.*UBSF2/);
});

function season6Fixture(t) {
  const {db,close} = playoffFixture();
  t.after(close);
  db.exec(`CREATE TABLE IF NOT EXISTS LeagueTeamNames(LeagueId,TeamId,DisplayName);
    INSERT INTO LeagueInfo VALUES(12671,'Season 6',0);
    INSERT INTO LeagueSeasons (SeasonId,LeagueName,Status,ExternalLeagueId,ChampionTeamId,CreatedAt,UpdatedAt)
      VALUES(1,'Season 6','ended',12671,5079706,'now','now');`);
  for (const team of teamsFrom(file('season6-placements.tsv'))) {
    db.prepare('INSERT INTO TeamInfo VALUES(?,?)').run(team.TeamId,team.TeamName);
  }
  const game = recordGame(db,12671);
  game(5796964736,5079706,8183916,5079706);
  game(5796999090,5079706,8183916,8183916);
  game(5906528808,8243842,4820955,8243842);
  game(5906536503,8243842,4820955,8243842);
  game(5906553377,8243842,4820955,4820955);
  game(5906635647,8243842,4820955,8243842);
  game(5906697501,8243842,4820955,4820955);
  game(5916903509,7820664,8272349,8272349);
  game(5916962117,8272349,7820664,8272349);
  game(5918664791,8183916,8215059,8183916);
  game(5918668062,5079706,8084200,5079706);
  game(5918709489,8215059,8183916,8183916);
  game(5918720604,5079706,8084200,5079706);
  const run = (map,apply=false) => legacyPlayoffReport(db,12671,file('season6.tsv'),map,apply);
  return {db,game,run};
}

test('Season 6 keeps both rematches distinct and imports only the bracket', t => {
  const {db,run} = season6Fixture(t);
  const before = db.prepare('SELECT total_changes()').pluck().get();
  const result = run(JSON.parse(file('season6.json')),true);
  assert.equal(db.prepare('SELECT total_changes()').pluck().get(),before+1);
  assert.equal(result.placements,file('season6-placements.tsv'));
  assert.deepEqual(result.checks.filter(c=>c.sheetNote).map(c=>c.label),['LB2.1','LB2.2','LBSF']);
  const ids = label=>result.checks.find(c=>c.label===label).matchIds;
  assert.deepEqual(ids('UB1.2'),[5918664791,5918709489]);
  assert.deepEqual(ids('UBF'),[5969619152,5969654161]);
  assert.deepEqual(ids('LBF'),[5980860064,5980902621,5980928051]);
  assert.deepEqual(ids('GF'),[5991507849,5991543439]);
  const final = readPlayoffBracket(db,12671).playoffBracket.grandFinals[0];
  assert.deepEqual([final.team1Id,final.team2Id,final.bestOf,final.team1Score,final.team2Score],[5079706,8183916,3,2,0]);
});

test('Season 6 rejects changes to the second ticket, sheet evidence and local archive cutoff', t => {
  const {game,run} = season6Fixture(t);
  const map = JSON.parse(file('season6.json'));
  const altered = structuredClone(map);
  altered.supplementalGames.at(-1).radiant_win = false;
  assert.throws(()=>run(altered,true),/discrepancies/);
  altered.supplementalGames.at(-1).match_id = altered.supplementalGames.at(-2).match_id;
  assert.throws(()=>run(altered),/supplemental game/);
  const changed = structuredClone(map);
  changed.sheetScores.LBSF.teamIds.reverse();
  assert.throws(()=>run(changed),/Recheck.*LBSF/);
  game(5918720605,5079706,8183916,5079706);
  assert.throws(()=>run(map),/end of the game archive/);
});

const season7 = {LeagueId:13177,ChampionTeamId:8421057,teams:teamsFrom(file('season7-placements.tsv'))};
const map7 = JSON.parse(file('season7.json'));

test('Season 7 advances two bye teams directly to the semifinals and crosses the semifinal losers', () => {
  const sheet = file('season7.tsv');
  const bracket = buildLegacyBracket(season7,sheet,map7);
  assert.deepEqual(bracket.upperBracket.map(r=>r.matches.length),[2,2,1]);
  assert.deepEqual(bracket.lowerBracket.map(r=>r.matches.length),[2,2,2,1,1]);
  assert.deepEqual(resolvePlayoffProgression(bracket).errors,[]);
  const [openers,semis] = bracket.upperBracket;
  assert.deepEqual(openers.matches.map(m=>m.winnerTo),['ub-r2-m1','ub-r2-m2']);
  assert.deepEqual(semis.matches.map(m=>[m.team1Id,m.loserTo]),[[8084200,'lb-r3-m2'],[8429121,'lb-r3-m1']]);
  const places = playoffPlacements({playoffBracket:bracket});
  assert.equal(places.size,10);
  for (const line of file('season7-placements.tsv').trimEnd().split('\n').slice(1)) {
    const [,id,,first,last] = line.split('\t');
    assert.deepEqual(places.get(Number(id)),{first:Number(first),last:Number(last || first)});
  }
  assert.throws(()=>buildLegacyBracket(season7,sheet,{...map7,upperByes:[8429121,8084200]}),/bye in UBSF1/);
  assert.throws(()=>buildLegacyBracket(season7,sheet,{...map7,upperByes:[8084200]}),/one bye/);
});

test('Season 7 requires five matching players for the untagged loss and flags new Series L games', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  db.exec("INSERT INTO LeagueInfo VALUES(13177,'Season 7 Summer',0)");
  const game = recordGame(db,13177);
  game(6078423680,8421057,7820664,7820664);
  game(6096628043,7980069,8084200,8084200);
  game(6096647036,8084200,0,8084200);
  game(6121986372,7820664,8435540,7820664);
  const player = db.prepare('INSERT INTO MatchTeamPlayer(MatchId,TeamId,PlayerId) VALUES(?,?,?)');
  for (let id=1;id<=5;id++) {
    player.run(6096628043,7980069,id);
    player.run(6096647036,0,id);
  }
  const bracket = buildLegacyBracket(season7,file('season7.tsv'),map7);
  const check = () => checkRecordedGames(db,season7,bracket,{...map7,excludedGames:{}});
  const checks = check();
  assert.deepEqual(checks.find(c=>c.label==='UBSF1'),{label:'UBSF1',ok:true,matchIds:[6096628043,6096647036]});
  assert.equal(db.prepare('SELECT TeamDire FROM MatchTeam WHERE MatchId=6096647036').pluck().get(),0);
  assert.match(checks.find(c=>c.label==='LBSF').provisionalNote,/Role Swap/);
  db.exec('UPDATE MatchTeamPlayer SET PlayerId=6 WHERE MatchId=6096647036 AND PlayerId=5');
  assert.throws(check,/five players/);
  db.exec('UPDATE MatchTeamPlayer SET PlayerId=5 WHERE MatchId=6096647036 AND PlayerId=6');
  game(6121986371,8435540,7820664,7820664);
  assert.throws(check,/provisional score for LBSF/);
});

test('Season 8 checks both semifinal lineups against the quarterfinals without moving Season 7 games', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  db.exec("INSERT INTO LeagueInfo VALUES(13177,'Season 7',0),(13450,'Season 8',0)");
  const current = recordGame(db,13450), previous = recordGame(db,13177);
  const cursed = 8520488, frost = 8520857;
  current(6246302221,8520013,4820955,4820955);
  current(6246366158,8507016,frost,frost);
  current(6250035373,cursed,8507628,cursed);
  current(6281375729,8507628,3845706,8507628);
  current(6281421016,3845706,8507628,8507628);
  previous(6262142908,frost,cursed,cursed);
  previous(6262196100,cursed,frost,frost);
  previous(6262254930,cursed,frost,frost);
  const series = [6262142908,6262196100,6262254930];
  const player = db.prepare('INSERT INTO MatchTeamPlayer(MatchId,TeamId,PlayerId) VALUES(?,?,?)');
  for (let i=1;i<=5;i++) {
    for (const id of [6250035373,...series]) player.run(id,cursed,i);
    for (const id of [6246366158,...series]) player.run(id,frost,i+5);
  }
  const season = {LeagueId:13450,ChampionTeamId:frost,teams:[
    ...teamsFrom(file('season8-placements.tsv')),
    {TeamId:3845706,TeamName:'Fickle Minds'},{TeamId:5725310,TeamName:'The Sheriff and his Deputies'},
  ]};
  const map = {...JSON.parse(file('season8.json')),excludedGames:{}};
  const bracket = buildLegacyBracket(season,file('season8.tsv'),map);
  const check = () => checkRecordedGames(db,season,bracket,map);
  const checks = check();
  assert.equal(checks.length,18);
  assert.deepEqual(checks.find(c=>c.label==='UBSF2'),{label:'UBSF2',matchIds:series,recordedLeagueId:13177,ok:true});
  assert.equal(checks.find(c=>c.label==='LB2.2').ok,true);
  assert.equal(db.prepare('SELECT COUNT(*) FROM MatchLeague WHERE LeagueId=13177').pluck().get(),3);
  const final = bracket.grandFinals[0];
  assert.deepEqual([final.team1Seed,final.team2Seed,final.team1Score,final.team2Score,final.bestOf],['2','1',2,1,3]);
  const places = playoffPlacements({playoffBracket:bracket});
  assert.equal(places.size,12);
  assert.deepEqual(places.get(8526030),{first:3,last:3});
  db.exec('UPDATE MatchTeamPlayer SET PlayerId=20 WHERE MatchId=6262196100 AND PlayerId=9');
  assert.throws(check,/five players/);
  db.exec('UPDATE MatchTeamPlayer SET PlayerId=9 WHERE MatchId=6262196100 AND PlayerId=20');
  map.misfiledSeries.UBSF2.matchIds[1] = series[0];
  assert.throws(check,/misfiled games/);
  map.misfiledSeries.UBSF2.matchIds = series;
  current(6262254931,cursed,frost,frost);
  assert.throws(check,/Conflicting evidence/);
});

test('Season 9 separates the upper final from the best-of-three rematch and recovers both blank scores', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  db.exec("INSERT INTO LeagueInfo VALUES(13807,'Season 9',0)");
  const game = recordGame(db,13807);
  const bing = 8649974, head = 8648309, meta = 8654912;
  game(6479734095,8649203,8649667,8649203);
  game(6529880057,bing,head,bing);
  game(6529914862,head,bing,head);
  game(6529957986,head,bing,head);
  game(6529960091,bing,head,head);
  game(6541666462,bing,meta,bing);
  game(6541698324,bing,meta,bing);
  game(6547392407,head,bing,head);
  game(6547431506,head,bing,bing);
  game(6547496740,head,bing,bing);
  const season = {LeagueId:13807,ChampionTeamId:bing,teams:[
    ...teamsFrom(file('season9-placements.tsv')),
    {TeamId:8598380,TeamName:'Head Bonk'},{TeamId:8649065,TeamName:'Long Tall Eyelash'},
  ]};
  const map = JSON.parse(file('season9.json'));
  const bracket = buildLegacyBracket(season,file('season9.tsv'),map);
  const checks = checkRecordedGames(db,season,bracket,map);
  assert.equal(checks.length,22);
  assert.deepEqual(checks.filter(c=>c.ok).map(c=>[c.label,c.matchIds]),[
    ['UBF',[6529880057,6529914862,6529960091]],
    ['LBF',[6541666462,6541698324]],
    ['GF',[6547392407,6547431506,6547496740]],
  ]);
  assert.equal(bracket.grandFinals[0].bestOf,3);
  const places = playoffPlacements({playoffBracket:bracket});
  assert.equal(places.size,16);
  assert.deepEqual([bing,head,meta].map(id=>places.get(id).first),[1,2,3]);
});

const season10 = {LeagueId:14211,ChampionTeamId:8731837,teams:teamsFrom(file('season10-placements.tsv'))};
const map10 = JSON.parse(file('season10.json'));

test('Season 10 opens the lower bracket with four new seeds and four upper losers', () => {
  const sheet = file('season10.tsv');
  const bracket = buildLegacyBracket(season10,sheet,map10);
  assert.equal(playoffMatches(bracket).length,18);
  assert.deepEqual(bracket.lowerBracket.map(r=>r.matches.length),[4,2,2,1,1]);
  assert.deepEqual(resolvePlayoffProgression(bracket).errors,[]);
  const lower = bracket.lowerBracket[0].matches;
  assert.deepEqual(lower.map(m=>[m.team1Seed,m.team2Seed]),[['1','10'],['4','11'],['3','12'],['2','9']]);
  assert.equal(bracket.upperBracket[0].matches[0].loserTo,lower[0].id);
  const places = playoffPlacements({playoffBracket:bracket});
  assert.equal(places.size,12);
  for (const line of file('season10-placements.tsv').trimEnd().split('\n').slice(1)) {
    const [,id,,first,last] = line.split('\t');
    assert.deepEqual(places.get(Number(id)),{first:Number(first),last:Number(last || first)});
  }
  assert.throws(()=>buildLegacyBracket(season10,sheet.replace('11\tBoringZone','11\tDraiden FanClub'),map10),/repeats opening team/);
  assert.throws(()=>buildLegacyBracket(season10,sheet.replace(/^.*\tLB1\.4\t.*$/m,''),map10),/one lower entrant/);
});

test('Season 10 never fills the missing SUS semifinal win with a regular-season game', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  db.exec("INSERT INTO LeagueInfo VALUES(14211,'Season 10',0)");
  const game = recordGame(db,14211);
  game(6683946674,7820664,8731837,8731837);
  game(6712260977,8736609,7820664,8736609);
  game(6737934388,7820664,8731837,7820664);
  game(6738001877,7820664,8731837,8731837);
  const bracket = buildLegacyBracket(season10,file('season10.tsv'),map10);
  const check = map => checkRecordedGames(db,season10,bracket,map).find(c=>c.label==='UBSF1');
  const semifinal = check(map10);
  assert.equal(semifinal.ok,false);
  assert.deepEqual(semifinal.matchIds,[6737934388,6738001877]);
  assert.match(semifinal.sheetNote,/SUS/);
  assert.throws(()=>check({...map10,firstPlayoffMatchId:123}),/must belong to this league/);
  game(6738010000,7820664,8731837,8731837);
  assert.throws(()=>check(map10),/Recheck.*UBSF1/);
});

test('Season 11 keeps the 16 seeds and mirrored upper losses without adding 0–0 matches', () => {
  const season = {LeagueId:14648,ChampionTeamId:8862456,teams:teamsFrom(file('season11-placements.tsv'))};
  const sheet = file('season11.tsv'), map = JSON.parse(file('season11.json'));
  const bracket = buildLegacyBracket(season,sheet,map);
  assert.equal(playoffMatches(bracket).length,22);
  assert.deepEqual(resolvePlayoffProgression(bracket).errors,[]);
  const [quarters,semis] = bracket.upperBracket;
  const starters = [...quarters.matches,...bracket.lowerBracket[0].matches];
  assert.deepEqual(starters.flatMap(m=>[Number(m.team1Seed),Number(m.team2Seed)]),
    [1,8,4,5,2,7,3,6,16,9,13,12,15,10,14,11]);
  assert.deepEqual(quarters.matches.map(m=>m.loserTo),['lb-r2-m4','lb-r2-m3','lb-r2-m2','lb-r2-m1']);
  assert.deepEqual(semis.matches.map(m=>m.loserTo),['lb-r4-m1','lb-r4-m2']);
  const final = bracket.grandFinals[0];
  assert.deepEqual([final.team1Seed,final.team2Seed,final.team1Score,final.team2Score],['7','10',2,3]);
  const places = playoffPlacements({playoffBracket:bracket});
  assert.equal(places.size,16);
  assert.deepEqual(places.get(8862456),{first:1,last:1});
  assert.throws(()=>buildLegacyBracket(season,sheet,{...map,mirrorUpperDrops:false}),/UB1.1 loser/);
});

test('Season 12 combines both Corg Club IDs and keeps the winner-first scores with the advancing teams', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  db.exec("INSERT INTO LeagueInfo VALUES(14993,'Season 12',0)");
  const game = recordGame(db,14993);
  game(7114931218,8733335,8991981,8733335);
  game(7114955860,8350476,8991981,8991981);
  game(7114987798,8991981,8733335,8991981);
  game(7133411488,8856249,8993176,8856249);
  game(7133414652,8856249,8993176,8993176);
  game(7133459693,8856249,8993176,8993176);
  const season = {LeagueId:14993, ChampionTeamId:4820955, teams:[
    ...teamsFrom(file('season12-placements.tsv')),{TeamId:8733335,TeamName:'Corg Club'},
  ]};
  const map = JSON.parse(file('season12.json'));
  const bracket = buildLegacyBracket(season,file('season12.tsv'),map);
  const checks = checkRecordedGames(db,season,bracket,map);
  assert.equal(checks.length,22);
  assert.deepEqual(checks.filter(c=>c.ok).map(c=>c.label),['UB1.4','LB3.2']);
  const final = bracket.grandFinals[0];
  assert.deepEqual([final.team1Id,final.team2Id,final.team1Score,final.team2Score],[4820955,9003789,3,2]);
  const places = playoffPlacements({playoffBracket:bracket});
  assert.equal(places.size,16);
  assert.deepEqual(places.get(8350476),{first:9,last:12});
  assert.equal(places.has(8733335),false);
  assert.deepEqual(places.get(8993176),{first:5,last:6});
});

test('Season 13 carries Los Polos Hermanos through both cropped lower bracket matches', () => {
  const season = {LeagueId:15482,ChampionTeamId:9115729,teams:teamsFrom(file('season13-placements.tsv'))};
  const bracket = buildLegacyBracket(season,file('season13.tsv'),JSON.parse(file('season13.json')));
  assert.equal(playoffMatches(bracket).length,22);
  assert.deepEqual(resolvePlayoffProgression(bracket).errors,[]);
  const opener = bracket.lowerBracket[0].matches[3], next = bracket.lowerBracket[1].matches[3];
  assert.deepEqual([opener.team1Id,opener.team1Score,opener.team2Seed,opener.team2Id,opener.team2Score],
    [8392481,1,'W8',9121135,2]);
  assert.deepEqual([next.team1Id,next.team1Score,next.team2Id,next.team2Score],[8856249,2,9121135,0]);
  const places = playoffPlacements({playoffBracket:bracket});
  assert.equal(places.size,16);
  assert.deepEqual(places.get(9121135),{first:9,last:12});
  assert.deepEqual(places.get(9125448),{first:3,last:3});
});

test('Season 14 matches both NeXty IDs and the Chappy alias, and flags the missing Bloosher win', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  db.exec("INSERT INTO LeagueInfo VALUES(15862,'Season 14',0)");
  const game = recordGame(db,15862);
  game(7573066864,8993180,9263428,9263428);
  game(7573104244,9263428,6819490,9263428);
  game(7578724333,9263076,9264130,9264130);
  game(7584065136,9004974,9263428,9263428);
  game(7584093171,9263428,9004974,9004974);
  game(7584130743,9263428,9004974,9263428);
  const bracket = buildLegacyBracket(season14,file('season14.tsv'),map14);
  const checks = checkRecordedGames(db,season14,bracket,{...map14,excludedGames:{}});
  assert.equal(checks.find(c=>c.label==='LB1.8').ok,true);
  assert.equal(checks.find(c=>c.label==='LB2.4').ok,true);
  assert.deepEqual(checks.filter(c=>c.sheetNote).map(c=>c.label),['LB1.3']);
  const final = bracket.grandFinals[0];
  assert.deepEqual([final.team1Id,final.team2Id,final.team1Score,final.team2Score],[9254070,6211373,1,3]);
});

test('Season 15 preserves the photo results, including the teams in the rematch and final', () => {
  const season = {LeagueId:16330,ChampionTeamId:9395827,teams:teamsFrom(file('season15-placements.tsv'))};
  const bracket = buildLegacyBracket(season,file('season15.tsv'),JSON.parse(file('season15.json')));
  assert.equal(playoffMatches(bracket).length,22);
  assert.deepEqual(resolvePlayoffProgression(bracket).errors,[]);
  const opener = bracket.upperBracket[0].matches[0], rematch = bracket.lowerBracket.at(-2).matches[0];
  assert.deepEqual([opener.team1Id,opener.team2Id,opener.team1Score,opener.team2Score],[9271354,9395827,2,0]);
  assert.deepEqual([rematch.team1Id,rematch.team2Id,rematch.team1Score,rematch.team2Score],[9395827,9271354,2,1]);
  const places = playoffPlacements({playoffBracket:bracket});
  assert.equal(places.size,16);
  for (const line of file('season15-placements.tsv').trimEnd().split('\n').slice(1)) {
    const [,id,,first,last] = line.split('\t');
    assert.deepEqual(places.get(Number(id)),{first:Number(first),last:Number(last || first)});
  }
});

test('a sheet-only opening sweep requires exact teams and a verified next match', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  const season = {LeagueId:16330,ChampionTeamId:9395827,teams:teamsFrom(file('season15-placements.tsv'))};
  const map = JSON.parse(file('season15.json'));
  const bracket = buildLegacyBracket(season,file('season15.tsv'),map);
  db.exec("INSERT INTO LeagueInfo VALUES(16330,'Season 15',0)");
  const game = recordGame(db,16330);
  const check = () => checkRecordedGames(db,season,bracket,map).find(c=>c.label==='LB1.4');
  map.excludedGames = {};
  assert.throws(check,/Recheck.*LB1.4/);
  game(7805236361,9414374,8081301,8081301);
  game(7805269416,8081301,9414374,9414374);
  game(7805309299,9414374,8081301,8081301);
  assert.equal(check().ok,false);
  assert.deepEqual(check().matchIds,[]);
  assert.ok(check().sheetNote);
  const ids = map.sheetScores['LB1.4'].teamIds;
  ids.reverse();
  assert.throws(check,/Recheck.*LB1.4/);
  ids.reverse();
  game(7805309300,ids[0],ids[1],ids[1]);
  assert.throws(check,/Recheck.*LB1.4/);
});

test('Season 17 flags four incomplete records and a three-game series shown as a sweep', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  const bracket = buildLegacyBracket(season17,file('season17.tsv'),map17);
  db.exec("INSERT INTO LeagueInfo VALUES(17636,'Season 17',0)");
  const game = recordGame(db,17636);
  game(8202261913,9657836,9414757,9657836);
  game(8214372211,9651329,9651156,9651329);
  game(8209182852,9640931,9622471,9622471);
  game(8209237158,9640931,9622471,9640931);
  game(8207922439,9641227,9651883,9641227);
  game(8213016535,9658543,9245820,9658543);
  game(8213055324,9658543,9245820,9245820);
  game(8221190271,9640931,9238661,9238661);
  game(8221239373,9640931,9238661,9640931);
  game(8221273508,9640931,9238661,9640931);
  const checks = () => checkRecordedGames(db,season17,bracket,map17);
  const flagged = checks().filter(c=>c.sheetNote);
  assert.deepEqual(flagged.map(c=>c.label),['UB1.2','LB1.1','LB1.2','LB2.3','LB3.1']);
  assert.ok(flagged.every(c=>!c.ok));
  assert.equal(flagged.at(-1).matchIds.length,3);
  db.exec('UPDATE MatchTeam SET WinnerId=9238661 WHERE MatchId=8221239373');
  assert.throws(checks,/Recheck.*LB3.1/);
  db.exec('UPDATE MatchTeam SET WinnerId=9640931 WHERE MatchId=8221239373');
  db.exec('UPDATE MatchTeam SET WinnerId=9651156 WHERE MatchId=8214372211');
  assert.throws(checks,/Recheck.*UB1.2/);
});

test('Season 18 flags a missing decider, scopes a restart to one game and rejects stale evidence', t => {
  const {db,close} = playoffFixture();
  t.after(close);
  const bracket = buildLegacyBracket(season18,file('season18.tsv'),map18);
  db.exec("INSERT INTO LeagueInfo VALUES(18089,'Season 18',0)");
  const game = recordGame(db,18089);
  game(8390810331,9790113,9814566,9814566);
  game(8390851487,9790113,9814566,9790113);
  game(8385399509,9345476,8392481,8392481);
  game(8385435760,9345476,9781672,9345476);
  game(8385480601,9345476,9781672,9345476);
  game(8385488509,9345476,9781672,9781672);
  const checks = map => checkRecordedGames(db,season18,bracket,map);
  const result = checks(map18);
  const partial = result.find(c=>c.label==='LB1.2');
  assert.equal(partial.ok,false);
  assert.match(partial.sheetNote,/Typical Bloosher/);
  const replayed = result.find(c=>c.label==='LB1.4');
  assert.equal(replayed.ok,true);
  assert.deepEqual(replayed.matchIds,[8385399509,8385435760,8385488509]);
  assert.equal(checks({...map18,excludedGames:{}}).find(c=>c.label==='LB1.4').ok,false);
  assert.throws(()=>checks({...map18,excludedGames:{1234:'Wrong game'}}),/this league/);
  const changed = structuredClone(map18);
  changed.sheetScores['LB1.2'].score = [2,1];
  assert.throws(()=>checks(changed),/Recheck/);
  game(8390851490,9790113,9814566,9814566);
  assert.throws(()=>checks(map18),/Recheck/);
});

test('the Season 16 transcription preserves seeds, scores, upper drops and the full set of finishes', () => {
  const bracket = buildLegacyBracket(field,'\uFEFF'+photo.replaceAll('\n','\r\n'),mapping);
  assert.equal(playoffMatches(bracket).length,22);
  assert.deepEqual(resolvePlayoffProgression(bracket).errors,[]);
  assert.equal(bracket.upperBracket[0].matches[0].loserToSlot,1);
  assert.equal(bracket.lowerBracket[0].matches[0].winnerToSlot,2);
  const final = bracket.grandFinals[0];
  assert.deepEqual([final.team1Seed,final.team2Seed,final.team1Score,final.team2Score],['E3','E1',1,3]);
  const places = playoffPlacements({playoffBracket:bracket});
  assert.equal(places.size,16);
  assert.deepEqual(places.get(9517485),{first:1,last:1});
  assert.deepEqual(places.get(8141244),{first:9,last:12});
  assert.deepEqual(places.get(8998481),{first:13,last:16});
});

test('a visual export with gaps between columns produces the same bracket as the photo rows', () => {
  const rows = photo.trimEnd().split('\n').slice(1).map(line=>line.split('\t'));
  const grid = ['Playoffs\t\tAdditional headers'];
  for (let i=0;i<rows.length;i+=2) {
    const games = rows.slice(i,i+2);
    grid.push(games.map(r=>[r[3],r[4],'',r[5]].join('\t')).join('\t\t'));
    grid.push(games.map(r=>['',r[1],'',''].join('\t')).join('\t\t'));
    grid.push(games.map(r=>[r[6],r[7],'',r[8]].join('\t')).join('\t\t'));
  }
  assert.deepEqual(buildLegacyBracket(field,grid.join('\n'),mapping),buildLegacyBracket(field,photo,mapping));
});

test('missing cells, ambiguous names, inconsistent paths and conflicting winners fail before import', () => {
  const parse = text => buildLegacyBracket(field,text,mapping);
  assert.throws(()=>buildLegacyBracket(field,photo),/The Underdogs/);
  assert.throws(()=>buildLegacyBracket(field,photo,{...mapping,leagueId:123}),/different league/);
  assert.throws(()=>parse(photo.replace('16960\tUB1.1','123\tUB1.1')),/row 2/);
  assert.throws(()=>parse(photo.replace('Mellow Fellas\t2','Mellow Fellas\t')),/row 2/);
  assert.throws(()=>parse(photo.replace('Mellow Fellas\t2','Mellow Fellas\t1')),/decided/);
  assert.throws(()=>parse(photo.replace('UBSF2','UBSF1')),/Duplicate/);
  assert.throws(()=>parse(photo.replace(/^.*\tLBF\t.*$/m,'')),/Missing series LBF/);
  assert.throws(()=>parse(photo.replace('Mellow Fellas\t0','PizzaDog\t0')),/UB1.1 winner/);
  assert.throws(()=>buildLegacyBracket({...field,ChampionTeamId:9499604},photo,mapping),/champion/);
});

function fixture(t) {
  const {db,close} = playoffFixture();
  t.after(close);
  db.exec(`CREATE TABLE IF NOT EXISTS LeagueTeamNames(LeagueId,TeamId,DisplayName);
    INSERT INTO LeagueInfo VALUES(16960,'Season 16',0);
    INSERT INTO LeagueSeasons (SeasonId,LeagueName,Status,ExternalLeagueId,ChampionTeamId,CreatedAt,UpdatedAt)
      VALUES(1,'Season 16','ended',16960,9517485,'now','now');`);
  for (const team of field.teams) db.prepare('INSERT INTO TeamInfo VALUES(?,?)').run(team.TeamId,team.TeamName);
  let id = 0;
  const record = (a,b,winner) => {
    db.prepare('INSERT INTO MatchTeam (MatchId,TeamRad,TeamDire,WinnerId,SeriesId) VALUES(?,?,?,?,0)').run(++id,a,b,winner);
    db.prepare('INSERT INTO MatchLeague VALUES(?,16960,NULL)').run(id);
  };
  record(8998481,9309409,8998481);
  for (const m of playoffMatches(buildLegacyBracket(field,photo,mapping))) {
    for (let i=0;i<m.team1Score+m.team2Score;i++) {
      const a = m.team1Id;
      const b = m.sheetLabel==='LB1.1' ? 9263428 : m.sheetLabel==='LB1.3' && i===1 ? 9309409 : m.team2Id;
      record(a,b,i<m.team1Score ? a : b);
    }
  }
  return db;
}

test('preview is read-only and a checked import creates one native bracket without modifying games or stages', t => {
  const db = fixture(t);
  const run = apply => legacyPlayoffReport(db,16960,photo,mapping,apply);
  const before = db.prepare('SELECT total_changes()').pluck().get();
  const {checks,placements:exported} = run(false);
  assert.equal(exported,placements);
  assert.equal(new Set(checks.flatMap(m=>m.matchIds)).size,55);
  assert.ok(checks.every(m=>m.ok));
  assert.equal(db.prepare('SELECT total_changes()').pluck().get(),before);
  const {bracket} = run(true);
  assert.equal(db.prepare('SELECT total_changes()').pluck().get(),before+1);
  const result = readPlayoffBracket(db,16960);
  assert.deepEqual(result.playoffBracket,bracket);
  assert.equal(playoffPlacements(result).size,16);
  assert.throws(()=>run(true),/saved bracket/);
});

test('the archive previews without writes, rolls back earlier seasons and never replaces saved results', t => {
  const db = fixture(t);
  const count = () => db.prepare('SELECT COUNT(*) FROM PlayoffBracket').pluck().get();
  assert.equal(playoffArchive(db,'preview',[16])[0].status,'ready');
  assert.equal(count(),0);
  assert.throws(()=>playoffArchive(db,'import',[16,6]),/Season 6/);
  assert.equal(count(),0);
  assert.equal(playoffArchive(db,'import',[16])[0].status,'imported');
  const changes = db.prepare('SELECT total_changes()').pluck();
  const before = changes.get();
  assert.equal(playoffArchive(db,'import',[16])[0].status,'unchanged');
  assert.equal(changes.get(),before);
  db.exec("UPDATE PlayoffBracket SET PlayoffStructure='{}' WHERE LeagueId=16960");
  assert.throws(()=>playoffArchive(db,'import',[16]),/different bracket/);
  assert.equal(db.prepare('SELECT PlayoffStructure FROM PlayoffBracket').pluck().get(),'{}');
});

test('the archive refuses a different placement file and seeded seasons even in preview', t => {
  const db = fixture(t);
  db.exec("UPDATE TeamInfo SET TeamName='Alternate' WHERE TeamId=8141244");
  assert.throws(()=>playoffArchive(db,'import',[16]),/placement file/);
  assert.equal(db.prepare('SELECT COUNT(*) FROM PlayoffBracket').pluck().get(),0);
  db.exec("INSERT INTO PlayoffSeeding(LeagueId,TeamId,Seed,Bracket) VALUES(16960,9517485,1,'upper')");
  assert.throws(()=>playoffArchive(db,'preview',[16]),/seeding/);
});

test('an import stops for unsupported aliases, missing evidence, existing seeding or active seasons', t => {
  const db = fixture(t);
  const run = map => legacyPlayoffReport(db,16960,photo,map,true);
  assert.throws(()=>run({...mapping,alternateIds:{8141244:[8998481]}}),/conflicting/);
  assert.throws(()=>run({...mapping,alternateIds:{}}),/discrepancies/);
  db.exec("INSERT INTO PlayoffSeeding(LeagueId,TeamId,Seed,Bracket) VALUES(16960,9517485,1,'upper')");
  assert.throws(()=>run(mapping),/seeding/);
  db.exec('UPDATE LeagueInfo SET Active=1 WHERE LeagueId=16960');
  assert.throws(()=>run(mapping),/inactive/);
  assert.equal(db.prepare('SELECT COUNT(*) FROM PlayoffBracket WHERE LeagueId=16960').pluck().get(),0);
});
