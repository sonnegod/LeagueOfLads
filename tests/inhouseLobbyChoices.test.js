import test from 'node:test';
import assert from 'node:assert/strict';
import {inhouseFixture} from './helpers/inhouseFixture.js';
import {inhouseBotFixture} from './helpers/inhouseBotFixture.js';
import {InhouseStore} from '../inhouses/store.js';

test('the second volunteer immediately closes captain sign-up and starts the draft coin flip', () => {
  const f = inhouseFixture({draftMode:'captain', manualCaptainSelection:true, random:() => 0});
  try {
    f.store.profile(1, 'Top rated');
    f.db.prepare('UPDATE InhousePlayers SET Rating=1500 WHERE PlayerId=1').run();
    const id = f.ten();
    for (let player = 1; player < 10; player++) f.store.ready(id, player);
    assert.equal(f.store.game(id).captainSelection, false);
    f.store.ready(id, 10);
    const opened = f.store.game(id);
    assert.equal(opened.captainSelection, true);
    assert.equal(opened.deadline, f.clock() + 20000);
    assert.equal(opened.draftChoice, null);
    assert.deepEqual(opened.allowedPicks, []);
    assert.throws(() => f.store.volunteerCaptain(id, 20, true), {status:403});
    f.store.volunteerCaptain(id, 8, true);
    f.store.volunteerCaptain(id, 8, true);
    assert.equal(f.store.game(id).captainSelection, true);
    f.advance(1000);
    f.store.volunteerCaptain(id, 9, true);
    const drafted = f.store.game(id);
    assert.equal(drafted.captainSelection, false);
    assert.deepEqual([drafted.captainA, drafted.captainB].sort(), [8,9]);
    assert.equal(drafted.draftChoice.coinWinnerId, drafted.captainA);
    assert.equal(drafted.deadline, f.clock() + 60000);
    assert.throws(() => f.store.volunteerCaptain(id, 1, true), {status:409});
  } finally {f.close();}
});

test('at expiry a volunteer keeps their spot and the highest-rated players fill the rest', () => {
  for (const volunteer of [null, 10]) {
    const f = inhouseFixture({manualCaptainSelection:true, random:() => 0});
    try {
      for (const [id, rating] of [[2,1500],[5,1400]]) {
        f.store.profile(id, `Player ${id}`);
        f.db.prepare('UPDATE InhousePlayers SET Rating=? WHERE PlayerId=?').run(rating, id);
      }
      const id = f.ten(); f.ready(id);
      f.store.volunteerCaptain(id, 9, true);
      f.store.volunteerCaptain(id, 9, false);
      if (volunteer) f.store.volunteerCaptain(id, volunteer, true);
      f.advance(19999); f.store.tick();
      assert.equal(f.store.game(id).captainSelection, true);
      f.advance(1);
      assert.throws(() => f.store.volunteerCaptain(id, 9, true), {status:409});
      f.store.tick();
      const game = f.store.game(id);
      assert.equal(game.status, 'awaiting_game');
      assert.equal(game.captainB, 2);
      assert.equal(game.captainA, volunteer ?? 5);
      assert.equal(game.lobbyChoices.pending, true);
    } finally {f.close();}
  }
});

for (const [winnerChoice, otherChoice, firstSide, lobbySide] of [
  ['player_first', null, 'B', 'A'],
  ['player_second', null, 'A', 'A'],
  ['lobby_priority', 'player_first', 'A', 'B'],
  ['lobby_priority', 'player_second', 'B', 'B'],
]) test(`captain coin flip assigns player draft order and lobby priority for ${winnerChoice}${otherChoice ? ` / ${otherChoice}` : ''}`, () => {
  const f = inhouseFixture({draftMode:'captain', queueMode:'preference', gameMode:2, manualDraftChoices:true, manualLobbyChoices:true, random:() => 1});
  try {
    const id = f.ten(), ready = f.ready(id);
    const store = new InhouseStore(f.db, {clock:f.clock, random:() => {throw Error('Do not flip the coin again');}});
    const {captainA, captainB} = ready;
    const choose = (actor, step, choice) => store.chooseDraft(id, actor, {step, choice});
    assert.equal(store.game(id).draftChoice.coinWinnerId, captainB);
    assert.deepEqual(ready.allowedPicks, []);
    assert.equal(ready.lobbyChoices.pending, false);
    assert.throws(() => store.pick(id, captainA, {turn:0, playerId:3}), {status:409});
    assert.throws(() => choose(captainA, 'priority', winnerChoice), {status:403});
    choose(captainB, 'priority', winnerChoice);
    if (otherChoice) {
      const next = store.game(id);
      assert.equal(next.draftChoice.captainId, captainA);
      assert.equal(next.turnSide, null);
      assert.throws(() => choose(captainB, 'priority', 'player_first'), {status:409});
      assert.throws(() => choose(captainA, 'player_order', 'lobby_priority'), {status:400});
      choose(captainA, 'player_order', otherChoice);
    }

    const otherSide = firstSide === 'A' ? 'B' : 'A';
    const order = [firstSide, otherSide, otherSide, firstSide, firstSide, otherSide, otherSide, firstSide];
    for (const [turn, side] of order.entries()) {
      const game = store.game(id);
      assert.equal(game.lobbyChoices.pending, false);
      assert.equal(game.turnSide, side);
      const current = side === 'A' ? captainA : captainB;
      const other = side === 'A' ? captainB : captainA;
      const playerId = game.allowedPicks[0];
      assert.throws(() => store.pick(id, other, {turn, playerId}), {status:403});
      store.pick(id, current, {turn, playerId});
    }
    const formed = store.game(id);
    assert.equal(formed.status, 'awaiting_game');
    assert.equal(formed.lobbyChoices.captainId, lobbySide === 'A' ? captainA : captainB);
    assert.equal(formed.lobbyChoices.pending, true);
    assert.equal(formed.lobbyChoices.deadline, f.clock() + 60000);
    for (const side of ['A', 'B']) assert.deepEqual(formed.players.filter(p => p.side === side).map(p => p.position).sort(), [1,2,3,4,5]);
  } finally {f.close();}
});

test('expired captain decisions select the remaining options and an automatic pick follows the chosen order', () => {
  const f = inhouseFixture({draftMode:'captain', manualDraftChoices:true, random:n=>n-1});
  try {
    const id = f.ten();
    const {captainA, captainB} = f.ready(id);
    f.advance(60001); f.store.tick();
    assert.equal(f.store.game(id).draftChoice.captainId, captainA);
    f.advance(60001); f.store.tick();
    const game = f.store.game(id);
    assert.equal(game.turn, 0);
    assert.equal(game.turnSide, 'B', 'Captain A automatically chose second pick');
    assert.equal(f.store.rawGame(id).ChoiceCaptain, captainB);
    f.advance(60001); f.store.tick();
    assert.equal(f.store.game(id).players.find(player => player.pickNumber === 1).side, 'B');
    assert.ok(f.store.auditLog().filter(row=>row.action === 'draft-choice').every(row=>row.details.automatic));
  } finally {f.close();}
});

for(const coin of [0,1])for(const first of ['radiant','dire','first_pick','second_pick'])for(const remaining of [0,1]) {
  test(`captain choices: coin ${coin}, ${first}, remaining option ${remaining}`,()=>{
    const f=inhouseFixture({gameMode:2,manualLobbyChoices:true,random:()=>coin});
    try {
      const id=f.ten(),initial=f.ready(id), captain=coin===0?initial.captainA:initial.captainB;
      const firstSide=coin===0?'A':'B',other=coin===0?'B':'A';
      assert.equal(initial.lobbyChoices.captainId,captain);assert.equal(initial.deadline,null);
      assert.throws(()=>f.store.chooseLobby(id,999,{turn:0,choice:first}),{status:403});
      f.store.chooseLobby(id,captain,{turn:0,choice:first});
      const next=f.store.game(id).lobbyChoices;
      assert.notEqual(next.captainId,captain);assert.equal(next.turn,1);
      assert.equal(next.kind,['radiant','dire'].includes(first)?'pick':'side');
      assert.throws(()=>f.store.chooseLobby(id,captain,{turn:0,choice:first}),{status:409});
      assert.throws(()=>f.store.chooseLobby(id,next.captainId,{turn:1,choice:first}),{status:400});
      const second=next.options[remaining];
      f.store.chooseLobby(id,next.captainId,{turn:1,choice:second});
      const done=f.store.game(id);
      const expectedRadiant=first==='radiant'?firstSide:first==='dire'?other:second==='radiant'?other:firstSide;
      const expectedPick=first==='first_pick'?firstSide:first==='second_pick'?other:second==='first_pick'?other:firstSide;
      assert.equal(done.lobbyChoices.radiantSide,expectedRadiant);assert.equal(done.lobbyChoices.firstPickSide,expectedPick);
      assert.equal(done.lobbyChoices.pending,false);assert.equal(done.deadline,null);
      assert.equal(done.lobbyJoinStartedAt,null);
      assert.throws(()=>f.store.chooseLobby(id,next.captainId,{turn:1,choice:second}),{status:409});
      assert.equal(f.store.auditLog().filter(a=>a.action==='lobby-choice').length,2);
    }finally{f.close();}
  });
}

test('captain choice deadlines auto-select only the remaining category, and All Pick has only a side choice',()=>{
  for(const mode of [1,2]){
    const f=inhouseFixture({gameMode:mode,manualLobbyChoices:true,random:n=>n-1});
    try {
      const id=f.ten(),game=f.ready(id);
      assert.equal(game.lobbyChoices.firstCaptainId,game.captainB);
      if(mode===1)assert.deepEqual(game.lobbyChoices.options,['radiant','dire']);
      f.advance(60001);f.store.tick();
      const next=f.store.game(id);
      if(mode===2){
        assert.equal(next.lobbyChoices.turn,1);assert.equal(next.lobbyChoices.kind,'side');
        assert.equal(next.lobbyChoices.firstPickSide,'A');
        assert.throws(()=>f.store.chooseLobby(id,game.captainA,{turn:1,choice:'first_pick'}),{status:400});
        f.advance(60001);f.store.tick();
      }
      const done=f.store.game(id);
      assert.equal(done.lobbyChoices.pending,false);
      assert.equal(done.deadline,null,'The bot starts the join timer when its lobby is ready');
      assert.equal(done.lobbyChoices.firstPickSide,mode===2?'A':null);
      assert.ok(f.store.auditLog().filter(a=>a.action==='lobby-choice').every(a=>a.details.automatic));
    }finally{f.close();}
  }
});

for(const pick of ['first_pick','second_pick'])test(`bot applies captain choices (${pick}), respects team B on Radiant and publishes rating changes on completion`,()=>{
  const f=inhouseBotFixture({draftMode:'captain',gameMode:2,manualDraftChoices:true,manualLobbyChoices:true,random:()=>1});
  try {
    const id=f.ten(),game=f.ready(id);
    f.step();assert.equal(f.commands.some(c=>c.name==='create'),false);
    f.store.chooseDraft(id, game.captainB, {step:'priority', choice:'lobby_priority'});
    f.store.chooseDraft(id, game.captainA, {step:'player_order', choice:'player_first'});
    for (let turn = 0; turn < 8; turn++) {
      const draft = f.store.game(id);
      f.store.pick(id, draft.turnSide === 'A' ? game.captainA : game.captainB, {turn, playerId:draft.allowedPicks[0]});
    }
    f.step();assert.equal(f.commands.some(c=>c.name==='create'),false);
    f.store.chooseLobby(id,game.captainB,{turn:0,choice:'radiant'});
    f.step();assert.equal(f.commands.some(c=>c.name==='create'),false);
    f.store.chooseLobby(id,game.captainA,{turn:1,choice:pick});
    f.step();
    const session=f.sessions.get(1),expected=pick==='first_pick'?2:1;
    assert.equal(session.lobby.cmPick,expected);assert.equal(session.lobby.selectionPriorityRules,0);
    f.fill(1);session.lobby.cmPick=expected===1?2:1;
    f.step();assert.equal(f.commands.at(-1).name,'details','Bot corrects the pick order before launch');
    f.step();assert.equal(f.commands.at(-1).name,'launch');f.step();
    assert.equal(f.store.game(id).radiantSide,'B');assert.equal(f.store.game(id).status,'playing');
    const mismatched=f.match(id,{matchId:90001,winner:null});
    assert.throws(()=>f.store.validateMatch(f.store.rawGame(id),mismatched),/captain choices/);
    let published=null;
    const stop=f.store.subscribe(()=>{if(f.store.game(id).status==='completed')published=f.store.snapshot();});
    Object.assign(session.lobby,{state:3,matchOutcome:2,matchDuration:600});f.advance(600000);f.step();stop();
    const completed=published.games.find(g=>g.id===id);
    assert.equal(completed.winner,'B');assert.equal(published.queue.length,0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM InhouseQueue WHERE InhouseId=?').get(id).n,0);
    for(const player of completed.players){
      assert.equal(player.ratingBefore,1000);
      assert.equal(player.ratingAfter,player.side==='B'?1012:988);
      assert.equal(player.ratingDelta,player.side==='B'?12:-12);
    }
    f.step();f.step();assert.equal(f.store.botStatus()[0].gameId,null);
  }finally{f.cleanup();}
});
