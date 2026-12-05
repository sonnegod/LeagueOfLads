import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import express from 'express';
import { readFileSync } from 'node:fs';
import DraftGodStore from '../config/draftGodStore.js';
import { createDraftGodRouter } from '../routes/draftGodRoutes.js';
import { isDraftGodOwner } from '../middleware/checkDraftGod.js';
import { ensurePublicScoutingSchema, publicScoutingPlayers, recordPublicSync } from '../config/publicScouting.js';
import { DEFAULT_FORMAT, analyzeDraft, assignLineup, sequenceFor, validateBoard, validateDraftState } from '../shared/draftModel.js';
import { migrateAnalytics } from '../analytics/store.js';
import { buildAnalytics } from '../analytics/build.js';
import { DraftScoutingReader } from '../analytics/draftScouting.js';
import { buildDraftHistory } from '../config/draftHistory.js';
import { buildDraftIntelligence } from '../config/draftIntelligence.js';
import { readDraftMeta } from '../config/draftMeta.js';
import { inflateSync } from 'node:zlib';
import { ensureGlobalHeroMetaSchema, normalizeGlobalHeroMeta } from '../config/globalHeroMeta.js';
import { ensurePublicAvailability } from '../analytics/sourceMetadata.js';

function fixture() {
  const db = new Database(':memory:'), pub = new Database(':memory:');
  db.exec(readFileSync(new URL('../scripts/db/ladsData.schema.sql', import.meta.url), 'utf8'));
  db.exec(`CREATE TABLE IF NOT EXISTS LeagueTeamNames (LeagueId INTEGER,TeamId INTEGER,DisplayName TEXT);
    CREATE TABLE IF NOT EXISTS LeagueRosterEntries (EntryId INTEGER PRIMARY KEY,LeagueId INTEGER,GroupId INTEGER,DisplayName TEXT,TeamId INTEGER,TeamSubmissionId INTEGER,SortOrder INTEGER);
    INSERT INTO LeagueInfo VALUES (10,'Previous',0),(20,'Test league',0),(30,'Upcoming signups',1);
    INSERT INTO LeagueSeasons (SeasonId,LeagueName,Status,ExternalLeagueId,CreatedAt,UpdatedAt) VALUES
      (1,'Previous','ended',10,'old','old'),(2,'Test league','ended',20,'old','old'),(3,'Upcoming signups','signup_closed',30,'now','now');
    INSERT INTO TeamInfo (TeamId,TeamName) VALUES (100,'Our team'),(200,'Opponent');
    INSERT INTO SeasonTeams (TeamSubmissionId,SeasonId,TeamName,SubmittedAt,UpdatedAt) VALUES
      (1,3,'New Alpha','now','now'),(2,3,'New Beta','now','now');`);
  for (let i = 1; i <= 30; i++) db.prepare('INSERT INTO HeroInfo VALUES (?,?)').run(i, `Hero ${i}`);
  for (let i = 1; i <= 11; i++) db.prepare('INSERT INTO PlayerInfo (PlayerId,PlayerName) VALUES (?,?)').run(i, `Player ${i}`);
  for (let i = 1; i <= 10; i++) db.prepare(`INSERT INTO SeasonTeamPlayers
    (TeamSubmissionId,PlayerId,Slot,MMR,DotaProfileUrl,ScreenshotMime,ScreenshotData) VALUES (?,?,?,6000,'url','image/png',X'00')`)
    .run(i <= 5 ? 1 : 2, i, (i - 1) % 5);
  pub.exec(`CREATE TABLE PublicMatchPlayer (MatchId INTEGER,PlayerId INTEGER,HeroId INTEGER,Won INTEGER,DateCreated TEXT,PRIMARY KEY(MatchId,PlayerId));
    CREATE TABLE PlayerInfo (PlayerId INTEGER PRIMARY KEY,PlayerName TEXT);`);
  ensurePublicScoutingSchema(pub);
  const now = () => Date.parse('2026-01-10T12:00:00Z');
  const analytics = new Database(':memory:'); analytics.pragma('foreign_keys=ON'); migrateAnalytics(analytics);
  const scouting = new DraftScoutingReader({ database: analytics, now });
  const store = new DraftGodStore(db, { now, scouting });
  const publish = (options = {}) => buildAnalytics({ league: db, publicDb: pub, analytics, now: new Date(now()), ...options });
  function game(id, date, league = 20, winner = 100) {
    db.prepare('INSERT INTO MatchTeam (MatchId,TeamRad,TeamDire,WinnerId,SeriesId) VALUES (?,100,200,?,0)').run(id, winner);
    db.prepare('INSERT INTO MatchLeague VALUES (?,?,?)').run(id, league, date);
    for (let player = 1; player <= 10; player++) {
      db.prepare('INSERT INTO MatchPlayer (MatchId,PlayerId,HeroId,Kills,Deaths,Assists,Lasthits,GPM,XPM) VALUES (?,?,?,0,0,0,0,0,0)').run(id, player, player);
      db.prepare('INSERT INTO MatchTeamPlayer (MatchId,PlayerId,TeamId) VALUES (?,?,?)').run(id, player, player <= 5 ? 100 : 200);
    }
    let a = 1, b = 6, banned = 11;
    DEFAULT_FORMAT.actions.forEach((action, order) => db.prepare('INSERT INTO PickInfo VALUES (?,?,?,?,?)')
      .run(id, Number(action[1] === 'P'), action[1] === 'P' ? action[0] === 'A' ? a++ : b++ : banned++, order, action[0] === 'A' ? 0 : 1));
  }
  const config = { seasonId: 2, ourTeam: 't100', opponentTeam: 't200', firstPick: true, radiant: true,
    asOf: '2026-01-03T12:00:00.000Z', format: DEFAULT_FORMAT,
    lineups: { our: [1,2,3,4,5].map(id => ({ id, role: id })), opponent: [6,7,8,9,10].map(id => ({ id, role: id - 5 })) } };
  return { db, pub, analytics, store, game, config, publish,
    context(input) { publish(); return store.context(input); },
    close() { db.close(); pub.close(); analytics.close(); } };
}

test('signup teams and five-player rosters are available before team IDs or matches exist', () => {
  const f = fixture(); try {
    const setup = f.store.setup(3);
    assert.deepEqual(setup.teams.map(t => t.key), ['s1', 's2']);
    assert.equal(setup.teams[0].roster.source, 'signup');
    const config = { ...f.config, seasonId: 3, ourTeam: 's1', opponentTeam: 's2' };
    const data = f.context(config);
    assert.equal(data.teams.s1.games, 0); assert.equal(Object.keys(data.players).length, 10);
    assert.equal(JSON.stringify(data).includes('Screenshot'), false);
    const model = analyzeDraft(data, config, []);
    assert.equal(model.score, 50); assert.equal(model.confidence, 'Unknown');
    assert.equal(model.recommendations.length, 0); // No invented ban likelihood for completely unknown heroes.
    assert.equal(publicScoutingPlayers(f.db).length, 10);
  } finally { f.close(); }
});

test('position phases use published drafts and selected roles, respecting the cutoff without another analytics build', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01'); f.game(2, '2026-01-04');
    const data = f.context(f.config);
    const profile = data.teamDraftProfiles.our.positionPhases;
    assert.equal(profile.first.drafts, 1, 'Future games stay outside the scouting cutoff');
    assert.equal(profile.second.drafts, 0);
    assert.deepEqual(profile.first.positions[1].phases, [1, 0, 0]);
    assert.equal(data.teamDraftProfiles.opponent.positionPhases.second.drafts, 1);
    assert.deepEqual(data.teamDraftProfiles.our.previousDrafts.map(row => row.matchId), [1]);
    assert.equal(data.teamDraftProfiles.opponent.previousDrafts[0].selectedTeamName, 'Opponent');
    assert.equal(data.teamDraftProfiles.opponent.previousDrafts[0].opponentTeamName, 'Our team');
    assert.equal(data.teamDraftProfiles.opponent.previousDrafts[0].actions.length, 24);
    f.db.exec('DELETE FROM PickInfo');
    const changed = structuredClone(f.config);
    changed.lineups.our[0].role = 5; changed.lineups.our[4].role = 1;
    const after = f.store.context(changed);
    assert.deepEqual(after.teamDraftProfiles.our.positionPhases.first.positions[5].phases, [1, 0, 0]);
    assert.equal(after.analytics.runId, data.analytics.runId, 'Position changes reuse the published scouting facts');
    assert.deepEqual(after.teamDraftProfiles.our.previousDrafts, data.teamDraftProfiles.our.previousDrafts, 'History comes from Analytics even after source draft rows disappear');
  } finally { f.close(); }
});

test('Draft God signup lineups follow the saved roster display order', () => {
  const f = fixture();
  try {
    f.db.prepare('INSERT INTO TeamRosterDisplayOrder VALUES (?, ?)').run(1, JSON.stringify([3, 0, 4, 1, 2]));
    const roster = () => f.store.setup(3).teams.find(team => team.key === 's1').roster.players.map(player => player.id);
    assert.deepEqual(roster(), [4, 1, 5, 2, 3]);
    for (let slot = 0; slot < 5; slot++) {
      f.db.prepare("INSERT INTO TeamRosterPlayers (TeamSubmissionId, Slot, PlayerId, FinalizedAt) VALUES (1, ?, ?, '2026-01-01')").run(slot, 5 - slot);
    }
    assert.deepEqual(roster(), [2, 5, 1, 4, 3]);
  } finally { f.close(); }
});

test('league comfort contains only selected-season played heroes and counts from the published cutoff', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01', 10); f.game(2, '2026-01-02', 20); f.game(3, '2026-01-02T13:00:00Z', 20, 200);
    f.game(4, '2026-01-04', 20);
    f.db.exec('UPDATE MatchPlayer SET HeroId=20 WHERE MatchId IN (1,4) AND PlayerId=1');
    f.db.exec('DELETE FROM PickInfo WHERE MatchId=3'); // Played heroes count even when no captain draft is saved.
    const data = f.context(f.config);
    assert.equal(data.players[1].games, 3, 'Broader historical evidence stays available to the model');
    assert.deepEqual(data.players[1].seasonComfort, { games: 2, wins: 1, heroes: [{ id: 1, games: 2, wins: 1 }] });
    assert.deepEqual(data.players[6].seasonComfort, { games: 2, wins: 1, heroes: [{ id: 6, games: 2, wins: 1 }] });
    f.db.exec('DELETE FROM MatchPlayer WHERE MatchId=2');
    assert.deepEqual(f.store.context(f.config).players[1].seasonComfort, data.players[1].seasonComfort, 'Requests use published Analytics, not newly changed raw rows');
    const prior = { ...f.config, seasonId: 1 };
    assert.deepEqual(f.store.context(prior).players[1].seasonComfort.heroes, [{ id: 20, games: 1, wins: 1 }]);
  } finally { f.close(); }
});

test('league comfort never falls back to earlier seasons when a signup season has no linked league yet', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01', 20);
    f.db.exec('UPDATE LeagueSeasons SET ExternalLeagueId=NULL WHERE SeasonId=3');
    const data = f.context({ ...f.config, seasonId: 3, ourTeam: 's1', opponentTeam: 's2' });
    assert.equal(data.players[1].games, 1);
    assert.deepEqual(data.players[1].seasonComfort, { games: 0, wins: 0, heroes: [] });
  } finally { f.close(); }
});

test('history is deduplicated, bounded by the cutoff, excludes same-day date-only/undated/remade games, and uses games as pick denominator', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01', 10); f.game(2, '2026-01-02T12:00:00Z');
    f.game(3, '2026-01-03T13:00:00Z'); f.game(4, '2026-01-03'); f.game(5, null); f.game(6, '2026-01-02', 20, 999);
    f.game(7, '2026-01-02'); f.db.prepare('UPDATE MatchTeam SET Rehost=1 WHERE MatchId=7').run();
    f.db.exec(`INSERT INTO MatchPlayer (MatchId,PlayerId,HeroId,Kills,Deaths,Assists,Lasthits,GPM,XPM) VALUES (2,1,1,0,0,0,0,0,0);
      INSERT INTO MatchTeamPlayer (MatchId,PlayerId,TeamId) VALUES (2,1,100);
      INSERT INTO PickInfo SELECT * FROM PickInfo WHERE MatchId=2;
      INSERT INTO LeagueTeamNames VALUES (20,100,'Scoped team');`);
    f.pub.exec(`INSERT INTO PublicMatchPlayer VALUES (1,1,1,1,'2026-01-02T10:00:00.000Z'),(2,1,20,1,'2026-01-04T00:00:00.000Z');`);
    const data = f.context(f.config);
    assert.equal(data.teams.t100.name, 'Scoped team'); assert.equal(data.coverage.matches, 2);
    assert.equal(data.players[1].games, 2); assert.equal(data.players[1].heroes[0].games, 2);
    assert.equal(data.teams.t100.heroes[1].picks, 2); assert.equal(data.teams.t100.games, 2);
    assert.deepEqual(data.players[1].publicHeroes.map(h => h.id), [1]);
    assert.equal(data.coverage.excludedUndated, 1);
    const initial = analyzeDraft(data, f.config, []);
    assert.equal(initial.recommendations.find(r => r.heroId === 6).pickRate, 1);
    assert.ok(Buffer.byteLength(JSON.stringify(data)) < 100000);
    const same = f.store.history(f.store.getSeason(2), f.config.asOf);
    assert.equal(same, f.store.history(f.store.getSeason(2), f.config.asOf));
  } finally { f.close(); }
});

test('assessment is symmetric, map side is independent, flex assignments are unique, and known role conflicts are rejected', () => {
  const f = fixture(); try {
    for (let i = 1; i <= 10; i++) f.game(i, '2026-01-01', 20, i <= 5 ? 100 : 200);
    const data = f.context(f.config), seq = sequenceFor(f.config);
    const board = seq.slice(0, 9).map((s, i) => ({ heroId: i < 7 ? 11 + i : s.side === 'our' ? 1 : 6, playerId: null }));
    assert.equal(analyzeDraft(data, f.config, board).score, 50);
    assert.equal(analyzeDraft(data, { ...f.config, radiant: false }, board).score, 50);
    const inverted = { ...f.config, firstPick: false, lineups: { our: f.config.lineups.opponent, opponent: f.config.lineups.our }, ourTeam: 't200', opponentTeam: 't100' };
    assert.equal(analyzeDraft(data, inverted, board).score, 50);
    const picks = [{ heroId: 1 }, { heroId: 2 }, { heroId: 3 }];
    const assignment = assignLineup(picks, f.config.lineups.our, data);
    assert.equal(assignment.valid, true); assert.equal(new Set(assignment.assignments.map(p => p.playerId)).size, 3);
    data.heroProfiles[1] = { roles: [1], tags: ['initiation'] };
    data.heroProfiles[2] = { roles: [1], tags: ['damage'] };
    assert.equal(assignLineup(picks, f.config.lineups.our, data).valid, false);
    assert.throws(() => validateBoard([...board, { heroId: 1 }], f.config), /once/);
    const duplicatePicks = seq.slice(0, 14).map((step, i) => ({ heroId: i + 1, playerId: step.side === 'our' && step.type === 'pick' ? 1 : null }));
    assert.throws(() => validateBoard(duplicatePicks, f.config), /two heroes/);
    const duplicate = structuredClone(f.config); duplicate.lineups.opponent[0].id = 1;
    assert.throws(() => validateDraftState({ version: 1, config: duplicate, board: [] }), /once/);
  } finally { f.close(); }
});

test('saved drafts persist with optimistic concurrency, alternatives, profile validation and deletion', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01');
    const state = { version: 1, config: f.config, board: [], undo: [], redo: [] };
    const draft = f.store.saveDraft(null, { name: 'Match plan', state });
    const changed = { ...state, board: [{ heroId: 11, playerId: null }], undo: [[]] };
    const saved = f.store.saveDraft(draft.id, { name: 'Plan A', state: changed, revision: draft.revision });
    assert.equal(saved.revision, 2); assert.equal(saved.state.board.length, 1);
    assert.throws(() => f.store.saveDraft(draft.id, { name: 'Stale tab', state, revision: 1 }), { status: 409 });
    assert.equal(f.store.getDraft(draft.id).name, 'Plan A');
    const alt = f.store.saveDraft(null, { name: 'Alternative', state: saved.state });
    assert.notEqual(alt.id, draft.id); assert.equal(f.store.listDrafts().length, 2);
    const patch=f.context(f.config).meta.current.key;
    f.store.saveHeroProfile(1, { roles: [1, 2], tags: ['initiation', 'lockdown'], patch });
    assert.deepEqual(f.store.context(f.config).heroProfiles[1].roles, [1, 2]);
    assert.throws(() => f.store.saveHeroProfile(1, { roles: [6], tags: ['imagined'] }), { status: 400 });
    f.store.deleteDraft(alt.id); assert.throws(() => f.store.getDraft(alt.id), { status: 404 });
  } finally { f.close(); }
});

test('Draft God rejects uninvited accounts regardless of cached access/admin privileges; responses cannot be publicly cached', async () => {
  const f = fixture(); const app = express(); app.use(express.json());
  app.use((req, res, next) => { req.isAuthenticated = () => req.headers['x-user'] !== undefined;
    req.user = req.headers['x-user'] ? { id: req.headers['x-user'] } : null;
    req.session = { canDraftGod: true, isAdmin: true }; next(); });
  app.use('/draftgod', createDraftGodRouter(f.store));
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const root = `http://127.0.0.1:${server.address().port}/draftgod`, owner = '76561198009485428';
  try {
    assert.equal(isDraftGodOwner(owner), true); assert.equal(isDraftGodOwner('invalid'), false);
    for (const [path, method] of [['', 'GET'], ['/context', 'POST'], ['/drafts','GET'], ['/drafts','POST'], ['/drafts/1','GET'], ['/drafts/1','PATCH'], ['/drafts/1','DELETE'], ['/heroes/1','PUT'], ['/meta/7.40c','PUT'], ['/players?search=Player','GET']]) {
      assert.equal((await fetch(root + path, { method })).status, 401);
      const denied = await fetch(root + path, { method, headers: { 'x-user': '76561198009485429' } });
      assert.equal(denied.status, 403); assert.equal(denied.headers.get('cache-control'), 'private, no-store');
    }
    const result = await fetch(root + '?seasonId=3', { headers: { 'x-user': owner } });
    assert.equal(result.status, 200); assert.equal((await result.json()).teams.length, 2);
    assert.equal((await fetch(root + '?seasonId=bad', { headers: { 'x-user': owner } })).status, 400);
  } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); f.close(); }
});

test('public collection distinguishes success from failure without erasing prior successful sync', () => {
  const f = fixture(); try {
    recordPublicSync(f.pub, 1, true); const previous = f.pub.prepare('SELECT * FROM PublicPlayerSync WHERE PlayerId=1').get();
    recordPublicSync(f.pub, 1, false, 'FETCH_FAILED'); const failed = f.pub.prepare('SELECT * FROM PublicPlayerSync WHERE PlayerId=1').get();
    assert.equal(failed.LastSuccessAt, previous.LastSuccessAt); assert.equal(failed.ErrorCode, 'FETCH_FAILED');
  } finally { f.close(); }
});

test('public scouting covers six months while retaining recent-game weighting and the chosen cutoff',()=>{
  const f=fixture();try{
    f.game(1,'2026-01-01');
    const from=new Date(Date.parse(f.config.asOf)-180*86400000).toISOString();
    const insert=f.pub.prepare('INSERT INTO PublicMatchPlayer VALUES(?,1,?,1,?)');
    insert.run(1,15,'2025-08-01T12:00:00.000Z');
    insert.run(2,15,'2026-01-02T12:00:00.000Z');
    insert.run(3,16,from);
    insert.run(4,17,new Date(Date.parse(from)-1).toISOString());
    insert.run(5,18,f.config.asOf);
    const data=f.context(f.config),player=data.players[1];
    assert.equal(data.coverage.public.lookbackDays,180);
    assert.equal(player.publicGames,3);
    assert.deepEqual(player.publicHeroes.map(hero=>[hero.id,hero.games]),[[15,2],[16,1]]);
    assert.ok(player.publicHeroes[0].weightedGames<1,'Old observations remain discounted rather than weighted as recent games');
  }finally{f.close();}
});

test('recent public practice shows a full 30 days from published facts, including cached snapshots and earlier cutoffs', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01');
    const cutoff = new Date('2026-01-10T12:00:00Z').getTime(), day = 86400000;
    const insert = f.pub.prepare('INSERT INTO PublicMatchPlayer VALUES (?,1,?,?,?)');
    insert.run(1, 15, 1, new Date(cutoff - day).toISOString());
    insert.run(2, 15, 0, new Date(cutoff - 20 * day).toISOString());
    insert.run(3, 16, 1, new Date(cutoff - 30 * day).toISOString());
    insert.run(4, 17, 1, new Date(cutoff - 30 * day - 1).toISOString());
    insert.run(5, 18, 1, new Date(cutoff).toISOString());
    const config = { ...f.config, asOf: new Date(cutoff).toISOString() };
    const data = f.context(config);
    assert.deepEqual(data.players[1].recentPublicHeroes, [{ id: 15, games: 2, wins: 1 }, { id: 16, games: 1, wins: 1 }]);
    assert.deepEqual(data.players[6].recentPublicHeroes, []);
    f.pub.exec('DELETE FROM PublicMatchPlayer');
    assert.deepEqual(f.store.context(config).players[1].recentPublicHeroes, data.players[1].recentPublicHeroes, 'Published facts work without a rebuild or live source reads');
    const earlier = f.store.context({ ...config, asOf: new Date(cutoff - 7 * day).toISOString() });
    assert.deepEqual(earlier.players[1].recentPublicHeroes.map(hero => [hero.id, hero.games]), [[16, 1], [17, 1], [15, 1]]);
  } finally { f.close(); }
});

test('private patch curation and boundary overrides are scoped, validated and reversible',()=>{
  const f=fixture();try{
    f.game(1,'2026-01-01');const context=f.context(f.config),patch=context.meta.current.key;
    f.store.saveHeroProfile(1,{roles:[1],tags:['late','physical'],patch});
    assert.equal(f.store.context(f.config).heroProfiles[1].patch,patch);
    const later={...f.config,asOf:'2026-01-10T11:00:00Z'};
    // A profile explicitly curated for this patch survives reopening; unrelated patches do not inherit it.
    assert.equal(f.store.context(later).heroProfiles[1].patch,patch);
    f.db.prepare('INSERT INTO DraftGodPatches VALUES (?,?,1,1,?,?,?)').run('test-next','2026-01-05T00:00:00Z','{}','fixture','2026-01-10T00:00:00Z');
    assert.equal(f.store.context(later).heroProfiles[1],undefined);
    f.store.saveHeroProfile(2,{roles:[1],tags:['damage']});
    assert.equal(f.store.context(f.config).heroProfiles[2],undefined);
    assert.throws(()=>f.store.saveHeroProfile(1,{roles:[1],tags:[],patch:'no-such-patch'}),{status:400});
    f.store.saveMetaOverride(patch,{heroId:1,transfer:0,note:'Mechanical reset'});
    assert.equal(f.store.context(f.config).meta.overrides[`${patch}:1`].transfer,0);
    assert.throws(()=>f.store.saveMetaOverride(patch,{heroId:1,transfer:2,note:'Invalid'}),{status:400});
    assert.throws(()=>f.store.saveMetaOverride(patch,{heroId:9999,transfer:0,note:'Invalid'}),{status:400});
    f.store.saveMetaOverride(patch,{heroId:1,transfer:null});
    assert.equal(f.store.context(f.config).meta.overrides[`${patch}:1`],undefined);
    assert.throws(()=>f.store.context({...f.config,metaMode:'all-time-wins'}),{status:400});
  }finally{f.close();}
});

test('published draft scouting matches the original model for live policies, historical cutoffs, and stand-ins', () => {
  const f = fixture(); try {
    for (let i = 1; i <= 8; i++) f.game(i, `2026-01-0${i}T09:00:00Z`, i <= 2 ? 10 : 20, i % 2 ? 100 : 200);
    f.game(9, '2026-01-10'); f.game(10, null);
    f.game(11, '2026-01-02'); f.db.exec('UPDATE MatchTeam SET Rehost=1 WHERE MatchId=11');
    f.pub.exec("INSERT INTO PublicMatchPlayer VALUES (1,1,1,1,'2026-01-02T10:00:00Z'),(2,11,2,0,'2026-01-04T10:00:00Z')");
    const run = f.publish().runId;
    for (const mode of ['adaptive', 'current', 'recent']) for (const asOf of [f.config.asOf, '2026-01-10T12:00:00.000Z']) {
      const config = { ...f.config, metaMode: mode, asOf,
        lineups: { ...f.config.lineups, our: [{ id: 11, role: 1 }, ...f.config.lineups.our.slice(1)] } };
      const meta = readDraftMeta(f.db, asOf);
      const expected = buildDraftHistory(f.db, 20, asOf, meta, mode);
      const actual = f.store.history(f.store.getSeason(2), asOf, mode);
      for (const key of ['players', 'teams', 'matchups', 'heroRates', 'matches', 'leagues', 'patchCounts', 'excludedUndated']) {
        assert.deepEqual(actual[key], expected[key], `${mode} ${asOf}: ${key}`);
      }
      const data = f.store.context(config);
      assert.equal(data.analytics.runId, run);
      assert.deepEqual(data.intelligence, buildDraftIntelligence(expected, config, { our: 100, opponent: 200 }, meta));
      assert.equal(data.players[11].publicGames, asOf === f.config.asOf ? 0 : 1);
      assert.equal(JSON.stringify(data).includes('6000'), false, 'Signup MMR is not a drafting input');
      assert.equal(JSON.stringify(data).includes('Screenshot'), false);
    }
  } finally { f.close(); }
});

test('opening drafts uses published evidence, survives unavailable sources, and picks up the next successful generation', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01');
    f.pub.exec("INSERT INTO PublicMatchPlayer VALUES (1,1,1,1,'2026-01-02T10:00:00Z')");
    const first = f.publish().runId;
    const config = { ...f.config, asOf: '2026-01-10T12:00:00.000Z' };
    assert.equal(f.store.context(config).coverage.matches, 1);
    f.game(2, '2026-01-04');
    f.pub.exec("INSERT INTO PublicMatchPlayer VALUES (2,1,2,0,'2026-01-05T10:00:00Z')");
    const unchanged = f.store.context(config);
    assert.equal(unchanged.coverage.matches, 1);
    assert.equal(unchanged.players[1].publicGames, 1);
    assert.equal(f.analytics.prepare('SELECT COUNT(*) n FROM AnalyticsRuns').get().n, 1, 'Requests do not launch analytics');
    assert.throws(() => f.publish({ beforePublish() { throw Error('interrupted refresh'); } }), /interrupted refresh/);
    assert.equal(f.store.context(config).analytics.runId, first);
    const next = f.publish().runId;
    assert.equal(f.store.context(config).analytics.runId, next);
    assert.equal(f.store.context(config).coverage.matches, 2);
    f.pub.exec('DROP TABLE PublicMatchPlayer');
    f.db.exec('DROP TABLE PickInfo; DROP TABLE MatchPlayer; DROP TABLE MatchTeamPlayer');
    const offline = f.store.context(config);
    assert.equal(offline.coverage.matches, 2);
    assert.equal(offline.players[1].publicGames, 2);
  } finally { f.close(); }
});

test('missing analytics reports a refresh requirement instead of rebuilding inside a draft request', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01');
    assert.throws(() => f.store.context(f.config), { status: 503, message: /analytics refresh/ });
    assert.equal(f.analytics.prepare('SELECT COUNT(*) n FROM AnalyticsRuns').get().n, 0);
    assert.equal(f.store.setup(3).teams.length, 2, 'Preparation remains accessible');
    assert.ok(f.store.saveDraft(null, { name: 'Saved plan', state: { version: 1, config: f.config, board: [] } }).id);
  } finally { f.close(); }
});

test('scouting failures preserve the last valid dataset without blocking analytics, and successful generations are retained in bounds', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01');
    const first = f.publish().runId;
    f.db.exec("INSERT INTO DraftGodMatchTelemetry (MatchId,SummaryJson,Status,CheckedAt) VALUES (1,'not-json','ready','2026-01-01')");
    for (let i = 0; i < 3; i++) {
      const run = f.publish().runId;
      assert.equal(f.analytics.prepare('SELECT Status FROM AnalyticsRuns WHERE RunId=?').get(run).Status, 'complete');
      assert.equal(f.store.context(f.config).analytics.runId, first);
      assert.ok(f.analytics.prepare("SELECT 1 FROM DataQualityIssues WHERE RunId=? AND Code='draft_scouting_build_failed'").get(run));
    }
    f.db.exec('DELETE FROM DraftGodMatchTelemetry');
    const replacement = f.publish().runId;
    assert.equal(f.store.context(f.config).analytics.runId, replacement);
    f.publish(); f.publish();
    for (const table of ['DraftScoutingRuns', 'DraftScoutingMatches', 'DraftScoutingHistories', 'DraftScoutingPublicHeroes']) {
      assert.ok(f.analytics.prepare(`SELECT COUNT(DISTINCT RunId) n FROM ${table}`).get().n <= 2);
      assert.equal(f.analytics.prepare(`SELECT COUNT(*) n FROM ${table} WHERE RunId=?`).get(first).n, 0);
    }
  } finally { f.close(); }
});

test('snapshot time bounds live requests, preserves historical windows, and does not claim stale public data is fresh', () => {
  const f = fixture(); try {
    f.game(1, '2019-12-31'); f.game(2, '2026-01-01');
    f.publish();
    // The snapshot keeps older evidence for replay, without extending a live five-year window.
    assert.equal(f.store.context({ ...f.config, asOf: '2020-01-02T12:00:00Z' }).coverage.matches, 1);
    const now = () => Date.parse('2026-01-14T12:00:00Z');
    const store = new DraftGodStore(f.db, { now, scouting: new DraftScoutingReader({ database: f.analytics, now }) });
    const data = store.context({ ...f.config, asOf: new Date(now()).toISOString() });
    assert.equal(data.asOf, '2026-01-10T12:00:00.000Z');
    assert.equal(data.analytics.stale, true);
    assert.equal(data.coverage.matches, 1);
    assert.equal(data.players[1].publicFresh, false);
    assert.equal(data.coverage.public.status, 'partial / stale');
  } finally { f.close(); }
});

test('explicit patch curation reweights published evidence without a source rescan or a new generation', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01');
    f.pub.exec("INSERT INTO PublicMatchPlayer VALUES (1,1,1,1,'2026-01-02T10:00:00Z')");
    f.db.prepare('INSERT INTO DraftGodPatches VALUES (?,?,1,1,?,?,?)')
      .run('test-boundary', '2026-01-05T00:00:00Z', '{}', 'fixture', '2026-01-10T00:00:00Z');
    f.publish();
    const config = { ...f.config, asOf: '2026-01-10T12:00:00.000Z' };
    assert.ok(f.store.context(config).players[1].effectiveGames > 0);
    f.store.saveMetaOverride('test-boundary', { transfer: 0, note: 'Explicit reset' });
    // Both league and public raw evidence can disappear after publication.
    f.db.exec('DROP TABLE PickInfo; DROP TABLE MatchPlayer; DROP TABLE MatchTeamPlayer');
    f.pub.exec('DROP TABLE PublicMatchPlayer');
    const changed = f.store.context(config);
    assert.equal(changed.players[1].effectiveGames, 0);
    assert.equal(changed.players[1].publicHeroes[0].weightedGames, 0);
    assert.equal(changed.players[1].games, 1, 'Familiarity is retained independently of outcome transfer');
    assert.equal(f.analytics.prepare('SELECT COUNT(*) n FROM AnalyticsRuns').get().n, 1);
  } finally { f.close(); }
});

test('missing public data still publishes league scouting with explicit unavailable coverage', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01');
    f.pub.exec('DROP TABLE PublicMatchPlayer');
    f.publish();
    const data = f.store.context(f.config);
    assert.equal(data.coverage.matches, 1);
    assert.equal(data.coverage.public.status, 'unavailable');
    assert.equal(data.players[1].publicFresh, false);
    assert.deepEqual(data.players[1].publicHeroes, []);
  } finally { f.close(); }
});

test('scheduled analytics persist evidence profiles and serve roster confidence without exposing signup inputs', () => {
  const f = fixture(); try {
    f.game(1, '2026-01-01');
    f.pub.exec("INSERT INTO PublicMatchPlayer VALUES (1,1,1,1,'2026-01-02T10:00:00Z')");
    const run = f.publish().runId;
    const league = f.analytics.prepare("SELECT Data FROM DraftScoutingHistories WHERE RunId=? AND LeagueId=20 AND Mode='adaptive'").get(run);
    const stored = JSON.parse(inflateSync(league.Data).toString());
    assert.equal(stored.players[1].heroes[1].evidence.version, 1);
    assert.equal(stored.players[1].heroes[1].lastPlayedAt, '2026-01-01');
    const pub = f.analytics.prepare("SELECT Data FROM DraftScoutingPublicHeroes WHERE RunId=? AND Mode='adaptive' AND PlayerId=1").get(run);
    const practice = JSON.parse(inflateSync(pub.Data).toString());
    assert.equal(practice[0].evidence.version, 1);
    assert.ok(practice[0].practiceGames > 0);
    const context = f.store.context({ ...f.config, asOf: '2026-01-10T12:00:00.000Z' });
    assert.equal(context.evidence.teams.our.players.length, 5);
    assert.equal(context.players[1].publicPracticeGames, practice[0].practiceGames);
    assert.equal(JSON.stringify(context.evidence).includes('MMR'), false);
    assert.equal(JSON.stringify(context.evidence).includes('Screenshot'), false);
  } finally { f.close(); }
});

test('nightly scoring reports are published, reused, bounded and served without per-match replay rows', () => {
  const f = fixture(); try {
    for (let id = 1; id <= 40; id++) f.game(id, new Date(Date.UTC(2025, 11, id)).toISOString(), 20, id % 2 ? 100 : 200);
    const run = f.publish().runId;
    const saved = f.analytics.prepare('SELECT * FROM DraftScoutingEvaluations WHERE RunId=?').get(run);
    const report = JSON.parse(saved.ReportJson);
    assert.equal(report.counts.evaluated, 10);
    assert.equal(report.cases.length, 10);
    const context = f.store.context({ ...f.config, asOf: '2026-01-10T12:00:00.000Z' });
    assert.equal(context.evaluation.counts.evaluated, 10);
    assert.equal(context.evaluation.cases, undefined);
    assert.ok(context.players[1].effectiveWins > 0);
    assert.ok(context.heroRates[1].effectiveGames > 0);
    f.publish();
    assert.equal(f.analytics.prepare('SELECT DataKey FROM DraftScoutingEvaluations ORDER BY RunId DESC LIMIT 1').get().DataKey, saved.DataKey);
    f.db.prepare('UPDATE MatchTeam SET WinnerId=200 WHERE MatchId=31').run();
    f.publish();
    const corrected = f.analytics.prepare('SELECT * FROM DraftScoutingEvaluations ORDER BY RunId DESC LIMIT 1').get();
    assert.notEqual(corrected.DataKey, saved.DataKey);
    assert.equal(f.analytics.prepare('SELECT COUNT(*) n FROM DraftScoutingEvaluations').get().n, 2);
    assert.deepEqual(f.analytics.pragma('foreign_key_check'), []);
  } finally { f.close(); }
});

test('global scouting snapshots respect cutoff time and paired replay requires previously observed public matches', () => {
  const f = fixture(); try {
    ensureGlobalHeroMetaSchema(f.pub); ensurePublicAvailability(f.pub);
    f.pub.exec('ALTER TABLE PublicMatchPlayer ADD COLUMN Kills INTEGER DEFAULT 0; ALTER TABLE PublicMatchPlayer ADD COLUMN Deaths INTEGER DEFAULT 0; ALTER TABLE PublicMatchPlayer ADD COLUMN Assists INTEGER DEFAULT 0');
    const heroes = normalizeGlobalHeroMeta(Array.from({ length: 60 }, (_, i) => ({ id: i + 1, pub_pick: 1000, pub_win: 500 })));
    f.pub.prepare('INSERT INTO PublicHeroMetaSnapshots VALUES(?,?,?)').run('2026-01-03', '2026-01-03T12:00:00.000Z', JSON.stringify(heroes));
    f.pub.prepare('INSERT INTO PublicHeroMetaSnapshots VALUES(?,?,?)').run('2026-01-10', '2026-01-10T10:00:00.000Z', JSON.stringify(heroes));
    for (let id = 1; id <= 30; id++) f.game(id, new Date(Date.UTC(2025, 11, id)).toISOString());
    f.game(31, '2026-01-02'); f.game(32, '2026-01-04');
    f.pub.exec(`INSERT INTO PublicMatchPlayer(MatchId,PlayerId,HeroId,Won,DateCreated) VALUES (1,1,1,1,'2026-01-02T10:00:00Z'),(2,1,2,1,'2026-01-02T11:00:00Z');
      INSERT INTO PublicMatchAvailability VALUES (1,1,'2026-01-03T10:00:00Z'),(2,1,'2026-01-05T10:00:00Z')`);
    const run = f.publish().runId;
    const before = f.store.context({ ...f.config, asOf: '2026-01-02T12:00:00.000Z' });
    assert.equal(before.globalMeta.usable, false);
    assert.deepEqual(before.globalMeta.heroes, {});
    const live = f.store.context({ ...f.config, asOf: '2026-01-10T12:00:00.000Z' });
    assert.equal(live.globalMeta.usable, true);
    assert.equal(live.globalMeta.observedAt, '2026-01-10T10:00:00.000Z');
    assert.equal(live.globalMeta.heroes[1].pickShare, 1 / 60);
    assert.equal(live.teamDraftProfiles.our.games, 32);
    const report = JSON.parse(f.analytics.prepare('SELECT ReportJson FROM DraftScoutingEvaluations WHERE RunId=?').get(run).ReportJson);
    assert.equal(report.cases.find(r => r.matchId === 31).pickPredictions.withGlobal.actions, 0, 'A later snapshot cannot predict an older game');
    assert.equal(report.cases.find(r => r.matchId === 32).pickPredictions.withGlobal.actions, 10);
    const firstKey = report.cases.find(r => r.matchId === 32).inputKey;
    f.pub.exec("UPDATE PublicMatchAvailability SET FirstObservedAtUtc='2026-01-06T10:00:00Z' WHERE MatchId=2");
    const nextRun = f.publish().runId;
    const repeated = JSON.parse(f.analytics.prepare('SELECT ReportJson FROM DraftScoutingEvaluations WHERE RunId=?').get(nextRun).ReportJson);
    assert.equal(repeated.cases.find(r => r.matchId === 32).inputKey, firstKey, 'Changing evidence observed after a game cannot affect its prediction');
    f.pub.exec("UPDATE PublicMatchAvailability SET FirstObservedAtUtc='2026-01-03T11:00:00Z' WHERE MatchId=2");
    const correctedRun = f.publish().runId;
    const corrected = JSON.parse(f.analytics.prepare('SELECT ReportJson FROM DraftScoutingEvaluations WHERE RunId=?').get(correctedRun).ReportJson);
    assert.notEqual(corrected.cases.find(r => r.matchId === 32).inputKey, firstKey);
    assert.equal(f.analytics.prepare('SELECT COUNT(DISTINCT RunId) n FROM DraftScoutingGlobalMeta').get().n, 2);
  } finally { f.close(); }
});
