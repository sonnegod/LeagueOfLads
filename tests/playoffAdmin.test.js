import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {playoffFixture as fixture} from './helpers/playoffFixture.js';
import {readPlayoffBracket,playoffSeriesCandidates} from '../config/playoffBracketAdmin.js';
import {refreshSeriesLifecycle,advanceCompletedPlayoffSeries} from '../config/seriesLifecycle.js';
import {createPlayoffRouter} from '../routes/playoffRoutes.js';
import {ScheduleStore} from '../betting/scheduleStore.js';
import {generatePlayoffBracket,playoffMatches,playoffLabels,playoffSlotLabel,playoffResult,playoffStartingSlots,reversePlayoffDrops,suggestPlayoffSeeding} from '../shared/playoffBracket.js';
import {playoffPlacements} from '../config/playerPlacements.js';
import {projectChallengePicks,snapshotChallengeBracket} from '../shared/bracketChallenge.js';

function recordedSeries(f,{id=50,stage='p',leagueId=100,teams=[1,4],winners=[1],bestOf=null,bracketMatchId=null}={}) {
  f.db.prepare('INSERT OR IGNORE INTO LeagueInfo VALUES(?,?,0)').run(leagueId,'Other league');
  f.db.prepare('INSERT INTO SeriesInfo(SeriesId,Team1,Team2,LeagueId,Stage,DateCreated) VALUES(?,?,?,?,?,?)').run(id,...teams,leagueId,stage,'2026-12-20');
  if(bestOf)f.db.prepare(`INSERT INTO SeriesLifecycle(SeriesId,BestOf,FormatSource,BracketMatchId,UpdatedAt)
    VALUES(?,?,'test',?,'2026-12-20')`).run(id,bestOf,bracketMatchId);
  for(const [index,winner]of winners.entries())recordedGame(f,id,id*10+index,teams,winner,leagueId,index);
  return id;
}
function recordedGame(f,seriesId,matchId,teams,winner,leagueId=100,index=0) {
  f.db.prepare('INSERT OR IGNORE INTO HeroInfo VALUES(1,?)').run('Hero 1');
  f.db.prepare('INSERT INTO MatchTeam(MatchId,TeamRad,TeamDire,WinnerId,SeriesId,Duration,StartTimeUtc) VALUES(?,?,?,?,?,1800,?)')
    .run(matchId,...teams,winner,0,1797800000+index*3600);
  f.db.prepare('INSERT INTO MatchLeague VALUES(?,?,?)').run(matchId,leagueId,'2026-12-20');
  f.db.prepare('INSERT INTO SeriesMatch(SeriesId,MatchId,DateCreated) VALUES(?,?,?)').run(seriesId,matchId,'2026-12-20');
  for(let player=1;player<=10;player++)f.db.prepare(`INSERT INTO MatchPlayer(MatchId,PlayerId,HeroId,Kills,Deaths,Assists,Lasthits,GPM,XPM)
    VALUES(?,?,1,0,0,0,0,0,0)`).run(matchId,player);
}

test('attaching a completed series uses recorded scores in bracket order and advances both teams',()=>{
  const f=fixture();try {
    const view=f.save(f.bracket),match=view.playoffBracket.upperBracket[0].matches[0];
    recordedSeries(f,{teams:[4,1],winners:[4,4]});
    const options=playoffSeriesCandidates(f.db,100,{matchId:match.id,team1Id:1,team2Id:4,bestOf:3});
    assert.deepEqual(options.map(item=>[item.seriesId,item.team1Score,item.team2Score]),[[50,0,2]]);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM SeriesLifecycle').get().n,0,'Candidate reads do not create lifecycle records');
    match.seriesId=50;match.team1Score=2; // Client scores cannot override the recorded result.
    const saved=f.save(view.playoffBracket),linked=saved.playoffBracket.upperBracket[0].matches[0];
    assert.deepEqual([linked.seriesId,linked.team1Score,linked.team2Score],[50,0,2]);
    assert.equal(saved.playoffBracket.upperBracket[1].matches[0].team1Id,4);
    assert.equal(saved.playoffBracket.lowerBracket[1].matches[0].team2Id,1);
    assert.equal(f.db.prepare('SELECT BracketMatchId FROM SeriesLifecycle WHERE SeriesId=50').get().BracketMatchId,match.id);
  }finally{f.close();}
});

test('an attached in-progress series follows later results and advances only after its clinch',()=>{
  const f=fixture();try {
    const view=f.save(f.bracket),match=view.playoffBracket.upperBracket[0].matches[0];
    recordedSeries(f);match.seriesId=50;
    const saved=f.save(view.playoffBracket);
    assert.equal(saved.matchDetails[match.id].seriesId,50);
    assert.equal(saved.matchDetails[match.id].team1Score,1);
    assert.equal(saved.playoffBracket.upperBracket[1].matches[0].team1Id,null);
    recordedGame(f,50,501,[4,1],4,100,1);
    refreshSeriesLifecycle(f.db,50);advanceCompletedPlayoffSeries(f.db,100);
    assert.equal(readPlayoffBracket(f.db,100).matchDetails[match.id].seriesStatus,'in_progress');
    recordedGame(f,50,502,[1,4],1,100,2);
    refreshSeriesLifecycle(f.db,50);advanceCompletedPlayoffSeries(f.db,100);
    const completed=readPlayoffBracket(f.db,100);
    assert.equal(completed.playoffBracket.upperBracket[0].matches[0].seriesId,50);
    assert.equal(completed.playoffBracket.upperBracket[1].matches[0].team1Id,1);
    assert.equal(completed.playoffBracket.lowerBracket[1].matches[0].team2Id,4);
    assert.equal(playoffResult(completed.playoffBracket.upperBracket[0].matches[0]).complete,true);
  }finally{f.close();}
});

test('attaching misclassified playoff games corrects BO2 and rejects actual group games',()=>{
  const f=fixture();try {
    const view=f.save(f.bracket),match=view.playoffBracket.upperBracket[0].matches[0];
    f.db.exec('INSERT INTO LeagueStageBoundaries VALUES(100,100,200)');
    recordedSeries(f,{stage:'g',bestOf:2,winners:[1,4]});
    recordedSeries(f,{id:10,stage:'g'});
    const query={matchId:match.id,team1Id:1,team2Id:4,bestOf:3};
    assert.deepEqual(playoffSeriesCandidates(f.db,100,query).map(item=>[item.seriesId,item.correctsStage]),[[50,true]]);
    match.seriesId=10;assert.throws(()=>f.save(view.playoffBracket),/Only playoff games/);
    match.seriesId=50;const saved=f.save(view.playoffBracket);
    assert.equal(saved.matchDetails[match.id].bestOf,3);
    assert.equal(saved.matchDetails[match.id].seriesStatus,'in_progress');
    assert.equal(f.db.prepare('SELECT Stage FROM SeriesInfo WHERE SeriesId=50').get().Stage,'p');
    assert.equal(saved.playoffBracket.upperBracket[1].matches[0].team1Id,null);
  }finally{f.close();}
});

test('series attachments reject wrong teams, leagues, formats and existing claims without changing the bracket',()=>{
  const f=fixture();try {
    const view=f.save(f.bracket),match=view.playoffBracket.upperBracket[0].matches[0],revision=view.revision;
    recordedSeries(f,{id:51,teams:[2,3]});
    recordedSeries(f,{id:52,leagueId:200});
    recordedSeries(f,{id:53,bestOf:5});
    recordedSeries(f,{id:54,bestOf:3,bracketMatchId:'gf-m1'});
    for(const [id,message]of [[51,/both teams/],[52,/this league/],[53,/format must match/],[54,/already attached/],[999,/this league/]]) {
      match.seriesId=id;assert.throws(()=>f.save(view.playoffBracket),message);
      assert.equal(readPlayoffBracket(f.db,100).revision,revision);
    }
    recordedSeries(f,{id:55,winners:[1,1,4]});match.seriesId=55;
    assert.throws(()=>f.save(view.playoffBracket),/conflict with this playoff format/);
    assert.equal(f.db.prepare('SELECT 1 FROM SeriesLifecycle WHERE SeriesId=55').get(),undefined);
    recordedSeries(f,{id:56});f.db.exec('UPDATE MatchTeam SET TeamDire=3 WHERE MatchId=560');match.seriesId=56;
    assert.throws(()=>f.save(view.playoffBracket),/Every recorded game/);
    recordedSeries(f,{id:57});
    f.db.exec('UPDATE MatchLeague SET LeagueId=200 WHERE MatchId=570');match.seriesId=57;
    assert.throws(()=>f.save(view.playoffBracket),/Every recorded game/);
  }finally{f.close();}
});

test('attachments cannot replace the participants of a downstream played match',()=>{
  const f=fixture();try {
    let view=f.save(f.bracket),match=view.playoffBracket.upperBracket[0].matches[0];
    recordedSeries(f,{winners:[4,4]});
    match.team1Score=2;view.playoffBracket.upperBracket[0].matches[1].team1Score=2;
    view=f.save(view.playoffBracket);view.playoffBracket.upperBracket[1].matches[0].team1Score=1;
    view=f.save(view.playoffBracket);const before=view.revision;
    view.playoffBracket.upperBracket[0].matches[0].seriesId=50;
    assert.throws(()=>f.save(view.playoffBracket),/already has a result/);
    assert.equal(readPlayoffBracket(f.db,100).revision,before);
    assert.equal(f.db.prepare('SELECT 1 FROM SeriesLifecycle WHERE SeriesId=50').get(),undefined);
  }finally{f.close();}
});

test('seed suggestions fill both qualified pools once and paths have unique readable labels',()=>{
  const f=fixture();try {
    const saved=f.save(f.bracket),matches=playoffMatches(saved.playoffBracket),labels=playoffLabels(saved.playoffBracket);
    assert.equal(new Set(labels.values()).size,matches.length);
    assert.equal(playoffSlotLabel(saved.playoffBracket,'ub-r2-m1',1),'Winner of UB1');
    assert.equal(playoffSlotLabel(saved.playoffBracket,'lb-r2-m1',2),'Loser of UB1');
    assert.deepEqual(saved.playoffBracket.upperBracket[0].matches.map(m=>[m.team1Id,m.team2Id]),[[1,4],[2,3]]);
    assert.equal(saved.playoffBracket.grandFinals[0].bestOf,5);
    assert.ok(saved.result.every(team=>['Moon','Sun'].includes(team.GroupName)));
  }finally{f.close();}
});

for(const [upper,lower] of [[6,4],[8,4],[7,5],[8,0],[4,3]]) {
  test(`a ${upper} upper / ${lower} lower draw publishes, advances, scores picks and places every entrant`,t=>{
    const f=fixture(upper);
    t.after(f.close);
    f.db.prepare('DELETE FROM PlayoffSeeding WHERE TeamId>?').run(upper+lower);
    const teams=readPlayoffBracket(f.db,100).result;
    const draw=suggestPlayoffSeeding(generatePlayoffBracket(teams),teams);
    draw.grandFinals[0].bestOf=5;
    const slots=playoffStartingSlots(draw);
    assert.equal(slots.length,teams.length);
    assert.equal(playoffMatches(draw).length,2*upper+lower-2);
    if(upper===6) {
      assert.deepEqual(draw.upperBracket[1].matches.map(match=>match.team1Seed),[1,2]);
      assert.deepEqual(draw.lowerBracket.map(round=>round.matches.length),[2,2,2,1,1]);
    }
    if(upper===8&&lower===4) {
      assert.ok(draw.lowerBracket[0].matches.every(match=>match.team1Id&&!match.team2Id));
      assert.equal(playoffSlotLabel(draw,'lb-r1-m1',2),'Loser of UB1');
    }
    if(!lower) {
      assert.equal(playoffSlotLabel(draw,'lb-r1-m1',1),'Loser of UB1');
      assert.equal(playoffSlotLabel(draw,'lb-r1-m1',2),'Loser of UB2');
    }
    let bracket=f.save(draw).playoffBracket;
    const board=snapshotChallengeBracket(bracket),picks={};
    while(!playoffResult(bracket.grandFinals[0]).complete) {
      const ready=playoffMatches(bracket).filter(m=>m.team1Id&&m.team2Id&&!playoffResult(m).complete);
      assert.ok(ready.length);
      for(const match of ready) {
        match.team1Score=match.bracket==='grand'?3:2;
        picks[match.id]=match.team1Id;
      }
      bracket=f.save(bracket).playoffBracket;
    }
    assert.deepEqual(projectChallengePicks(board,picks).picks,picks);
    const places=playoffPlacements({playoffBracket:bracket});
    assert.deepEqual(new Set(places.keys()),new Set(teams.map(t=>t.TeamId)));
  });
}

test('only a complete drop reversal can be selected and publishing freezes it',t=>{
  const f=fixture(8);
  t.after(f.close);
  const reversed=reversePlayoffDrops(f.bracket);
  const partial=structuredClone(reversed);
  partial.upperBracket[1]=f.bracket.upperBracket[1];
  assert.throws(()=>f.save(partial),/match paths/);
  const saved=f.save(reversed).playoffBracket;
  assert.equal(playoffSlotLabel(saved,'lb-r2-m1',2),'Loser of UB4');
  assert.equal(playoffSlotLabel(saved,'lb-r4-m1',2),'Loser of UB5');
  assert.throws(()=>f.save(f.bracket),/match paths/);
});

test('upper semifinal losers cross over to avoid a rematch with their first-round opponents',()=>{
  const f=fixture(8);try {
    const opening=f.bracket.upperBracket[0].matches;
    for(const match of [...opening,...f.bracket.lowerBracket[0].matches])match.team1Score=2;
    let bracket=f.save(f.bracket).playoffBracket;
    for(const match of [...bracket.upperBracket[1].matches,...bracket.lowerBracket[1].matches])match.team2Score=2;
    bracket=f.save(bracket).playoffBracket;
    for(const match of bracket.lowerBracket[2].matches)match.team1Score=2;
    bracket=f.save(bracket).playoffBracket;

    const drops=bracket.lowerBracket[3].matches;
    assert.deepEqual(drops.map(match=>[match.team1Id,match.team2Id]),[
      [opening[0].team2Id,opening[2].team1Id],
      [opening[2].team2Id,opening[0].team1Id],
    ]);
    assert.equal(playoffSlotLabel(bracket,drops[0].id,2),'Loser of UB6');
    assert.equal(playoffSlotLabel(bracket,drops[1].id,2),'Loser of UB5');
  }finally{f.close();}
});

test('the current eight-upper, eight-lower format publishes all sixteen entrants and preserves its paths',()=>{
  const f=fixture(8);try {
    const saved=f.save(f.bracket),bracket=saved.playoffBracket;
    assert.equal(saved.result.length,16);assert.equal(playoffMatches(bracket).length,22);
    assert.deepEqual(bracket.lowerBracket.map(round=>round.matches.length),[4,4,2,2,1,1]);
    assert.equal(bracket.upperBracket[0].matches[0].loserTo,'lb-r2-m1');
  }finally{f.close();}
});

test('a 1–0 BO3 score stays in progress; a clinch advances winner and loser, and BO5 needs three wins',()=>{
  const f=fixture();try {
    f.save(f.bracket);
    const next=readPlayoffBracket(f.db,100).playoffBracket;next.upperBracket[0].matches[0].team1Score=1;
    let saved=f.save(next).playoffBracket;
    assert.equal(saved.upperBracket[1].matches[0].team1Id,null);
    assert.equal(saved.lowerBracket[1].matches[0].team2Id,null);
    saved.upperBracket[0].matches[0].team1Score=2;saved=f.save(saved).playoffBracket;
    assert.equal(saved.upperBracket[1].matches[0].team1Id,1);assert.equal(saved.lowerBracket[1].matches[0].team2Id,4);
    assert.equal(saved.upperBracket[1].matches[0].team1Seed,1);
    assert.equal(playoffResult({bracket:'grand',bestOf:5,team1Id:1,team2Id:2,team1Score:2,team2Score:0}).complete,false);
    assert.equal(playoffResult({bracket:'grand',bestOf:5,team1Id:1,team2Id:2,team1Score:3,team2Score:1}).complete,true);
  }finally{f.close();}
});

test('duplicate entrants, wrong pools, malformed scores and changed match paths cannot be published',()=>{
  const f=fixture();try {
    for(const corrupt of [b=>b.upperBracket[0].matches[0].team2Id=1,b=>b.upperBracket[0].matches[0].team1Id=5,
      b=>b.upperBracket[0].matches[0].team1Score=3,b=>b.upperBracket[0].matches[0].team1Score='bad',b=>b.upperBracket[0].matches[0].winnerTo='gf-m1']) {
      const bad=structuredClone(f.bracket);corrupt(bad);assert.throws(()=>f.save(bad));
      assert.equal(readPlayoffBracket(f.db,100).playoffBracket,null);
    }
  }finally{f.close();}
});

test('stale saves retain newer results and downstream played matches block earlier winner changes',()=>{
  const f=fixture();try {
    const first=f.save(f.bracket),copy=structuredClone(first.playoffBracket);
    copy.upperBracket[0].matches.forEach(m=>{m.team1Score=2;});let current=f.save(copy);
    assert.throws(()=>f.save(first.playoffBracket,first.revision),/changed while you were editing/);
    current.playoffBracket.upperBracket[1].matches[0].team1Score=2;current=f.save(current.playoffBracket);
    const before=readPlayoffBracket(f.db,100).revision;
    current.playoffBracket.upperBracket[0].matches[0].team1Score=0;current.playoffBracket.upperBracket[0].matches[0].team2Score=2;
    assert.throws(()=>f.save(current.playoffBracket),/already has a result/);
    assert.equal(readPlayoffBracket(f.db,100).revision,before);
  }finally{f.close();}
});

test('round due dates are optional, validated, and can be edited or cleared after play starts',()=>{
  const f=fixture();try {
    const first=f.save(f.bracket);
    assert.equal(first.playoffBracket.roundDueDates,undefined);
    const dates={'upper:1':'2026-12-22','lower:1':'2026-12-23','grand:1':'2027-01-05'};
    const bracket=first.playoffBracket;
    bracket.roundDueDates=dates;
    f.save(bracket);
    assert.deepEqual(readPlayoffBracket(f.db,100).playoffBracket.roundDueDates,dates);
    for(const invalid of [
      {'upper:1':'2026-02-29'},
      {'upper:1':'2026-12-22T00:00:00Z'},
      {'upper:99':'2026-12-22'},
    ]) {
      assert.throws(()=>f.save({...bracket,roundDueDates:invalid}),/valid calendar date|round in the official/);
    }
    const started=readPlayoffBracket(f.db,100).playoffBracket;
    started.upperBracket[0].matches[0].team1Score=1;
    f.save(started);
    const edited=f.save({...started,roundDueDates:{'lower:1':'2026-12-24'}});
    assert.deepEqual(edited.playoffBracket.roundDueDates,{'lower:1':'2026-12-24'});
    assert.equal(edited.playoffBracket.upperBracket[0].matches[0].team1Score,1);
    f.save({...edited.playoffBracket,roundDueDates:{}});
    assert.equal(readPlayoffBracket(f.db,100).playoffBracket.roundDueDates,undefined);
  }finally{f.close();}
});

test('recorded live series allow manual scores and advance while retaining the series link',()=>{
  const f=fixture();try {
    const current=f.save(f.bracket),match=current.playoffBracket.upperBracket[0].matches[0];
    f.db.prepare("INSERT INTO SeriesInfo(SeriesId,Team1,Team2,LeagueId,Stage,DateCreated) VALUES(50,?,?,100,'p','2026-11-10')").run(match.team1Id,match.team2Id);
    f.db.prepare("INSERT INTO SeriesLifecycle(SeriesId,BestOf,FormatSource,BracketMatchId,Status,Team1Wins,Team2Wins,UpdatedAt) VALUES(50,3,'playoffs',?,'in_progress',1,0,'2026-11-10')").run(match.id);
    const view=readPlayoffBracket(f.db,100);assert.equal(view.matchDetails[match.id].seriesId,50);assert.equal(view.matchDetails[match.id].team1Score,1);
    assert.equal(view.matchDetails[match.id].seriesStatus,'in_progress');
    view.playoffBracket.upperBracket[0].matches[0].team1Score=2;
    const saved=f.save(view.playoffBracket),linked=saved.playoffBracket.upperBracket[0].matches[0];
    assert.deepEqual([linked.seriesId,linked.team1Score,linked.team2Score,linked.resultSource],[50,2,0,'manual']);
    assert.equal(saved.playoffBracket.upperBracket[1].matches[0].team1Id,match.team1Id);
    assert.equal(saved.playoffBracket.lowerBracket[1].matches[0].team2Id,match.team2Id);
    assert.equal(playoffResult({...linked,...saved.matchDetails[match.id]}).complete,true);
    assert.equal(f.db.prepare('SELECT Team1Wins FROM SeriesLifecycle WHERE SeriesId=50').get().Team1Wins,1);
  }finally{f.close();}
});

test('manual scores can be applied when attaching a series and survive later imports and saves',()=>{
  const f=fixture();try {
    const view=f.save(f.bracket),match=view.playoffBracket.upperBracket[0].matches[0];
    recordedSeries(f);
    Object.assign(match,{seriesId:50,team1Score:0,team2Score:1,resultSource:'manual',seriesStatus:'in_progress'});
    let saved=f.save(view.playoffBracket);
    assert.equal(saved.playoffBracket.upperBracket[1].matches[0].team1Id,null);
    assert.equal(saved.playoffBracket.upperBracket[0].matches[0].seriesId,50);
    recordedGame(f,50,501,[1,4],1,100,1);
    refreshSeriesLifecycle(f.db,50);advanceCompletedPlayoffSeries(f.db,100);
    saved=f.save(readPlayoffBracket(f.db,100).playoffBracket);
    let linked=saved.playoffBracket.upperBracket[0].matches[0];
    assert.deepEqual([linked.team1Score,linked.team2Score,linked.resultSource],[0,1,'manual']);
    assert.equal(saved.matchDetails[match.id].team1Score,undefined,'Recorded details must not replace the manual score');
    assert.equal(saved.playoffBracket.upperBracket[1].matches[0].team1Id,null);
    linked.team2Score=2;saved=f.save(saved.playoffBracket);
    linked=saved.playoffBracket.upperBracket[0].matches[0];
    assert.equal(playoffResult({...linked,...saved.matchDetails[match.id]}).complete,true);
    assert.equal(saved.playoffBracket.upperBracket[1].matches[0].team1Id,4);
    assert.equal(saved.playoffBracket.lowerBracket[1].matches[0].team2Id,1);
    assert.equal(f.db.prepare('SELECT Team1Wins FROM SeriesLifecycle WHERE SeriesId=50').get().Team1Wins,2);
  }finally{f.close();}
});

test('completed attached scores can be overridden, cleared and validated without detaching',()=>{
  const f=fixture();try {
    const view=f.save(f.bracket),match=view.playoffBracket.upperBracket[0].matches[0];
    recordedSeries(f,{winners:[1,1]});match.seriesId=50;
    let saved=f.save(view.playoffBracket),linked=saved.playoffBracket.upperBracket[0].matches[0];
    Object.assign(linked,{team1Score:0,team2Score:2,resultSource:'manual'});
    saved=f.save(saved.playoffBracket);
    assert.equal(saved.playoffBracket.upperBracket[1].matches[0].team1Id,4);
    assert.equal(saved.playoffBracket.lowerBracket[1].matches[0].team2Id,1);
    linked=saved.playoffBracket.upperBracket[0].matches[0];
    linked.team2Score=0;saved=f.save(saved.playoffBracket);
    assert.equal(saved.playoffBracket.upperBracket[0].matches[0].seriesId,50);
    assert.equal(saved.playoffBracket.upperBracket[1].matches[0].team1Id,null);
    assert.equal(saved.playoffBracket.lowerBracket[1].matches[0].team2Id,null);
    const revision=saved.revision;
    saved.playoffBracket.upperBracket[0].matches[0].team1Score=3;
    assert.throws(()=>f.save(saved.playoffBracket),/valid BO3 score/);
    assert.equal(readPlayoffBracket(f.db,100).revision,revision);
  }finally{f.close();}
});

test('manual overrides still protect participants in downstream played matches',()=>{
  const f=fixture();try {
    const view=f.save(f.bracket),match=view.playoffBracket.upperBracket[0].matches[0];
    recordedSeries(f,{winners:[1,1]});match.seriesId=50;
    view.playoffBracket.upperBracket[0].matches[1].team1Score=2;
    let saved=f.save(view.playoffBracket);
    saved.playoffBracket.upperBracket[1].matches[0].team1Score=1;
    saved=f.save(saved.playoffBracket);
    const linked=saved.playoffBracket.upperBracket[0].matches[0];
    Object.assign(linked,{team1Score:0,team2Score:2,resultSource:'manual'});
    assert.throws(()=>f.save(saved.playoffBracket),/already has a result/);
    assert.equal(readPlayoffBracket(f.db,100).revision,saved.revision);
  }finally{f.close();}
});

test('fixture kickoff and format match linked team IDs, and official names refresh without changing bracket history',()=>{
  const f=fixture();try {
    f.save(f.bracket);const schedules=new ScheduleStore(f.db);
    f.db.exec(`INSERT INTO LeagueSeasons(SeasonId,LeagueName,Status,ExternalLeagueId,CreatedAt,UpdatedAt) VALUES(1,'Active','active',100,'2026-11-01','2026-11-01');
      INSERT INTO SeasonTeams(TeamSubmissionId,SeasonId,TeamName,ExternalTeamId,SubmittedAt,UpdatedAt) VALUES(11,1,'Different signup name',1,'2026-11-01','2026-11-01'),(12,1,'Opponent',4,'2026-11-01','2026-11-01');`);
    const fixture=schedules.save(1,{team1Key:11,team2Key:12,stage:'playoff',bestOf:3,scheduledStartUtc:'2026-11-11T01:00:00Z'});
    const before=readPlayoffBracket(f.db,100).revision;
    f.db.prepare('UPDATE TeamInfo SET TeamName=? WHERE TeamId=1').run('Official team name');
    const view=readPlayoffBracket(f.db,100),detail=view.matchDetails['ub-r1-m1'];
    assert.equal(detail.kickoff,fixture.ScheduledStartUtc);assert.equal(detail.bestOf,3);
    assert.equal(view.playoffBracket.upperBracket[0].matches[0].team1Name,'Official team name');
    assert.equal(view.revision,before,'Reading aliases must not rewrite recorded bracket JSON');
  }finally{f.close();}
});

test('playoff endpoints retain admin authentication and public responses expose only bracket data',async()=>{
  const f=fixture(),app=express();let server;
  try {
    app.use(express.json());app.use('/admin',(req,res,next)=>req.get('x-admin')==='yes'?next():res.sendStatus(403));
    app.use(createPlayoffRouter({db:f.db,activeLeague:()=>100}));
    server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
    const url=`http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(url+'/admin/playoffBracket')).status,403);
    assert.equal((await fetch(url+'/admin/playoffBracket/series?matchId=ub-r1-m1&team1Id=1&team2Id=4&bestOf=3')).status,403);
    assert.equal((await fetch(url+'/admin/saveBracket',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);
    const initial=await(await fetch(url+'/admin/playoffBracket',{headers:{'x-admin':'yes'}})).json();
    f.bracket.roundDueDates={'upper:1':'2026-12-22'};
    const saved=await fetch(url+'/admin/saveBracket',{method:'POST',headers:{'Content-Type':'application/json','x-admin':'yes'},body:JSON.stringify({bracketData:f.bracket,revision:initial.revision})});
    assert.equal(saved.status,200);
    recordedSeries(f);
    const options=await fetch(url+'/admin/playoffBracket/series?matchId=ub-r1-m1&team1Id=1&team2Id=4&bestOf=3',{headers:{'x-admin':'yes'}});
    assert.equal(options.status,200);assert.equal(options.headers.get('cache-control'),'private, no-store');
    assert.equal((await options.json()).series[0].seriesId,50);
    const attached=f.bracket;attached.upperBracket[0].matches[0].seriesId=50;
    const current=readPlayoffBracket(f.db,100);
    const linked=await fetch(url+'/admin/saveBracket',{method:'POST',headers:{'Content-Type':'application/json','x-admin':'yes'},
      body:JSON.stringify({bracketData:attached,revision:current.revision})});
    assert.equal(linked.status,200);assert.equal((await linked.json()).matchDetails['ub-r1-m1'].seriesId,50);
    assert.equal((await fetch(url+'/admin/playoffBracket/series?matchId=unknown&team1Id=1&team2Id=4&bestOf=3',{headers:{'x-admin':'yes'}})).status,400);
    const publicData=await(await fetch(url+'/getCurrentBracket?leagueId=100')).json();
    assert.deepEqual(Object.keys(publicData).sort(),['matchDetails','playoffBracket']);
    assert.deepEqual(publicData.playoffBracket.roundDueDates,{'upper:1':'2026-12-22'});
    assert.equal((await fetch(url+'/getCurrentBracket?leagueId=invalid')).status,400);
  }finally{server?.closeAllConnections();if(server)await new Promise(resolve=>server.close(resolve));f.close();}
});
