import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import express from 'express';
import { readFileSync } from 'node:fs';
import DraftGodStore from '../config/draftGodStore.js';
import { createDraftGodRouter } from '../routes/draftGodRoutes.js';
import { createSiteManagementRouter } from '../routes/siteManagementRoutes.js';
import { canUseDraftGod, DRAFT_GOD_OWNER_ID } from '../middleware/checkDraftGod.js';
import { DEFAULT_FORMAT, analyzeDraft, assignLineup } from '../shared/draftModel.js';
import { emptyDraftPlan, applyDraftPlan, planBrief, placeDraftTarget, draftTargetSection, validateDraftPlan } from '../shared/draftPlan.js';

function fixture() {
  const db = new Database(':memory:'); db.exec(readFileSync(new URL('../scripts/db/ladsData.schema.sql', import.meta.url), 'utf8'));
  db.exec(`INSERT INTO LeagueSeasons(SeasonId,LeagueName,Status,CreatedAt,UpdatedAt) VALUES(1,'Test','active','now','now');
    INSERT INTO SeasonTeams(TeamSubmissionId,SeasonId,TeamName,CaptainId,SubmittedAt,UpdatedAt) VALUES(1,1,'Alpha',1,'now','now'),(2,1,'Beta',6,'now','now'),(3,1,'Gamma',13,'now','now')`);
  for (const id of [DRAFT_GOD_OWNER_ID,1,2,3,4,5,6,7,8,9,10,12,13]) db.prepare('INSERT INTO PlayerInfo(PlayerId,PlayerName) VALUES(?,?)').run(id, `Player ${id}`);
  for (let id = 1; id <= 20; id++) db.prepare('INSERT INTO HeroInfo VALUES(?,?)').run(id, `Hero ${id}`);
  // Alpha has a finalized roster; Beta only its sign-up roster; Gamma is never provisioned.
  for (const id of [1,2,3,4,5]) db.prepare("INSERT INTO TeamRosterPlayers VALUES(1,?,?,'now')").run(id, id - 1);
  for (const id of [6,7,8,9,10]) db.prepare("INSERT INTO SeasonTeamPlayers VALUES(2,?,?,3000,'',' ',x'00')").run(id, id - 6);
  db.prepare("INSERT INTO SeasonTeamPlayers VALUES(3,12,0,3000,'',' ',x'00')").run();
  const store = new DraftGodStore(db, { now: () => Date.parse('2026-01-10T12:00:00Z') });
  store.workspaces.provision('s1', true); store.workspaces.provision('s2', true);
  const workspace = key => store.workspaces.list(DRAFT_GOD_OWNER_ID).find(w => w.teamKey === key);
  const a = workspace('s1'), b = workspace('s2');
  const config = { seasonId: 1, ourTeam: 's1', opponentTeam: 's2', radiant: true, firstPick: true,
    asOf: '2026-01-03T00:00:00Z', format: DEFAULT_FORMAT,
    lineups: { our: [1,2,3,4,5].map(id => ({ id, role: id })), opponent: [6,7,8,9,10].map(id => ({ id, role: id - 5 })) } };
  const state = { version: 1, config, plan: emptyDraftPlan(), board: [], undo: [], redo: [] };
  return { db, store, a, b, state };
}
const steam = id => String(76561197960265728n + BigInt(id));

test('pick and ban phases persist, move without duplicates, and preserve legacy targets and notes', () => {
  const f = fixture(); try {
    const config = f.state.config;
    let plan = { ...emptyDraftPlan(), targets: [{ heroId: 1, kind: 'ban', playerId: 6, note: 'Respect this opener' }] };
    assert.equal(draftTargetSection(plan.targets[0]), 'ban-early');
    assert.equal(draftTargetSection({ heroId: 8, kind: 'backup', note: '' }), 'pick-early', 'Old backup heroes stay visible under Early picks');
    validateDraftPlan(plan, config);
    plan = placeDraftTarget(plan, config, 2, 'pick-middle', { playerId: 1 });
    plan = placeDraftTarget(plan, config, 3, 'pick-middle', { playerId: 2 });
    plan = placeDraftTarget(plan, config, 3, 'pick-middle', { beforeHeroId: 2 });
    assert.deepEqual(plan.targets.filter(t => t.kind === 'pick').map(t => t.heroId), [3, 2]);
    plan = placeDraftTarget(plan, config, 1, 'ban-late');
    assert.equal(plan.targets.find(t => t.heroId === 1).playerId, 6);
    plan = placeDraftTarget(plan, config, 1, 'pick-early');
    assert.deepEqual(plan.targets.find(t => t.heroId === 1), { heroId: 1, kind: 'pick', phase: 'early', playerId: null, note: 'Respect this opener' });
    plan = placeDraftTarget(plan, config, 4, 'ban-middle', { playerId: 7 });
    plan = placeDraftTarget(plan, config, 5, 'ban-late');
    plan = placeDraftTarget(plan, config, 6, 'pick-late');
    plan = placeDraftTarget(plan, config, 7, 'ban-early');
    assert.equal(new Set(plan.targets.map(t => t.heroId)).size, plan.targets.length);
    const saved = f.store.saveDraft(null, { workspaceId: f.a.id, name: 'Phased plan', state: { ...f.state, plan } }, 1);
    assert.deepEqual(f.store.getDraft(saved.id, 2).state.plan, plan);
    const data = { heroes: plan.targets.map(t => ({ id: t.heroId, name: `Hero ${t.heroId}` })), players: {}, teams: { s1: { name: 'Alpha' }, s2: { name: 'Beta' } } };
    const brief = planBrief(data, config, plan);
    for (const section of ['Picks · Early', 'Picks · Middle', 'Picks · Late', 'Bans · Early', 'Bans · Middle', 'Bans · Late']) assert.ok(brief.includes(section));
    assert.match(brief, /Respect this opener/);
    assert.throws(() => validateDraftPlan({ ...plan, targets: [{ ...plan.targets[0], phase: 'unknown' }] }, config), /selected lineups/);
    assert.throws(() => placeDraftTarget(plan, config, 1, 'unknown-early'), /valid hero/);
  } finally { f.db.close(); }
});

test('workspace plans are shared with the whole roster and isolated from other teams; private documents stay owner-only', () => {
  const f = fixture(); try {
    const plan = f.store.saveDraft(null, { workspaceId: f.a.id, name: 'Team plan', state: f.state }, 1);
    assert.equal(f.store.getDraft(plan.id, 2).canEdit, true, 'Every roster player edits, not only the captain');
    assert.equal(f.store.listDrafts(6).length, 0);
    assert.throws(() => f.store.getDraft(plan.id, 6), { status: 404 });
    assert.throws(() => f.store.saveDraft(plan.id, { name: 'Overwritten', state: f.state, revision: 1 }, 6), { status: 404 });
    f.store.saveDraft(plan.id, { name: 'Edited by player 2', state: f.state, revision: 1 }, 2);
    f.store.saveDraft(null, { workspaceId: f.a.id, name: 'Copy', state: f.state }, 5);
    assert.equal(f.store.listDrafts(3).length, 2);
    assert.deepEqual(f.store.workspaces.members(f.a.id, 4).map(m => m.id).sort((x, y) => x - y), [1, 2, 3, 4, 5]);
    assert.deepEqual(f.store.workspaces.members(f.b.id, 7).map(m => m.id).sort((x, y) => x - y), [6, 7, 8, 9, 10], 'Sign-up roster until a roster is finalized');
    assert.equal(canUseDraftGod(f.db, steam(12)), false, 'Unprovisioned teams have no access');
    f.store.deleteDraft(plan.id, 2);
    const legacy = f.store.saveDraft(null, { name: 'Legacy private', state: f.state });
    assert.equal(legacy.workspaceId, null);
    assert.throws(() => f.store.getDraft(legacy.id, 1), { status: 404 });
    assert.equal(f.store.listDrafts(1).length, 1);
    assert.equal(f.store.listDrafts(DRAFT_GOD_OWNER_ID, 0).length, 1);
    assert.equal(f.store.listDrafts(DRAFT_GOD_OWNER_ID, f.a.id).length, 1);
  } finally { f.db.close(); }
});

test('upgrading legacy drafts preserves their state and keeps them in the owner-only archive', () => {
  const f = fixture(); try {
    f.db.exec('DROP TABLE DraftGodDrafts; CREATE TABLE DraftGodDrafts(DraftId INTEGER PRIMARY KEY,Name TEXT,StateJson TEXT,Revision INTEGER,CreatedAt TEXT,UpdatedAt TEXT)');
    const state = JSON.stringify(f.state);
    f.db.prepare('INSERT INTO DraftGodDrafts VALUES(1,?,?,7,?,?)').run('Legacy preparation', state, 'before', 'before');
    const migrated = new DraftGodStore(f.db);
    assert.equal(f.db.prepare('SELECT StateJson FROM DraftGodDrafts').get().StateJson, state);
    assert.equal(migrated.getDraft(1).revision, 7);
    assert.equal(migrated.getDraft(1).workspaceId, null);
    assert.throws(() => migrated.getDraft(1, 1), { status: 404 });
  } finally { f.db.close(); }
});

test('access follows the roster, team revocation and the active season live; scope is immutable and revisions are optimistic', () => {
  const f = fixture(); try {
    const plan = f.store.saveDraft(null, { workspaceId: f.a.id, name: 'Original', state: f.state }, 1);
    assert.throws(() => f.store.saveDraft(plan.id, { workspaceId: f.b.id, name: 'Moved', state: f.state, revision: 1 }, DRAFT_GOD_OWNER_ID), { status: 400 });
    assert.throws(() => f.store.saveDraft(null, { workspaceId: f.b.id, name: 'Wrong team', state: f.state }, 6), { status: 400 });
    const next = structuredClone(f.state); next.plan.goals = 'Our private opening';
    f.store.saveDraft(plan.id, { name: 'Updated', state: next, revision: 1 }, 2);
    assert.throws(() => f.store.saveDraft(plan.id, { name: 'Stale', state: f.state, revision: 1 }, 1), { status: 409 });
    assert.equal(f.store.getDraft(plan.id, 1).state.plan.goals, 'Our private opening');
    // Leaving the roster removes access at once; the captain keeps it even off the five.
    f.db.prepare('DELETE FROM TeamRosterPlayers WHERE TeamSubmissionId=1 AND PlayerId IN (1,2)').run();
    assert.equal(canUseDraftGod(f.db, steam(2)), false);
    assert.throws(() => f.store.getDraft(plan.id, 2), { status: 404 });
    assert.equal(canUseDraftGod(f.db, steam(1)), true);
    // Revoking the team cuts everyone off but keeps the plans for the owner and for re-provisioning.
    f.store.workspaces.provision('s1', false);
    assert.equal(canUseDraftGod(f.db, steam(3)), false);
    assert.equal(f.store.getDraft(plan.id, DRAFT_GOD_OWNER_ID).name, 'Updated');
    assert.equal(f.store.workspaces.list(DRAFT_GOD_OWNER_ID).find(w => w.id === f.a.id).active, false);
    f.store.workspaces.provision('s1', true);
    assert.equal(f.store.getDraft(plan.id, 3).name, 'Updated');
    // Access is only for the active season.
    f.db.prepare("UPDATE LeagueSeasons SET Status='ended' WHERE SeasonId=1").run();
    assert.equal(canUseDraftGod(f.db, steam(3)), false);
    assert.equal(canUseDraftGod(f.db, steam(6)), false);
    assert.deepEqual(f.store.workspaces.provisioning(), { season: null, teams: [] });
    assert.throws(() => f.store.workspaces.provision('s1', true), { status: 409 });
  } finally { f.db.close(); }
});

test('site management provisions active-season teams; nobody else can change access', async () => {
  const f = fixture(), app = express(); app.use(express.json());
  app.use((req, res, next) => { const user = req.headers['x-user']; req.isAuthenticated = () => Boolean(user); req.user = user ? { id: user } : null; next(); });
  app.use('/site-management', createSiteManagementRouter({ report: () => ({}), draftWorkspaces: f.store.workspaces }));
  app.use('/draftgod', createDraftGodRouter(f.store));
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const root = `http://127.0.0.1:${server.address().port}`;
  const request = (path, actor, method = 'GET', body) => fetch(root + path, { method, headers: { 'x-user': steam(actor), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  try {
    const listed = await (await request('/site-management/draft-lab/teams', DRAFT_GOD_OWNER_ID)).json();
    assert.equal(listed.season.id, 1);
    assert.deepEqual(listed.teams.map(t => [t.key, t.provisioned]), [['s1', true], ['s2', true], ['s3', false]]);
    assert.deepEqual(listed.teams.find(t => t.key === 's3').players.map(p => p.id), [12, 13], 'Sign-up roster plus the captain');
    assert.equal(canUseDraftGod(f.db, steam(13)), false);
    const granted = await (await request('/site-management/draft-lab/teams/s3', DRAFT_GOD_OWNER_ID, 'PUT', { enabled: true })).json();
    assert.equal(granted.teams.find(t => t.key === 's3').provisioned, true);
    assert.equal(canUseDraftGod(f.db, steam(12)), true); assert.equal(canUseDraftGod(f.db, steam(13)), true);
    assert.equal((await request('/site-management/draft-lab/teams/s9', DRAFT_GOD_OWNER_ID, 'PUT', { enabled: true })).status, 400);
    assert.equal((await request('/site-management/draft-lab/teams/s3', DRAFT_GOD_OWNER_ID, 'PUT', { enabled: 'yes' })).status, 400);
    // Players, captains included, cannot provision, revoke or invite.
    assert.equal((await request('/site-management/draft-lab/teams', 1)).status, 403);
    assert.equal((await request('/site-management/draft-lab/teams/s1', 1, 'PUT', { enabled: false })).status, 403);
    assert.equal((await request('/draftgod/workspaces', 1, 'POST', { seasonId: 1, teamKey: 's3' })).status, 404);
    assert.equal((await request(`/draftgod/workspaces/${f.a.id}/members`, 1, 'PUT', { playerId: 12, role: 'editor' })).status, 404);
    assert.equal(canUseDraftGod(f.db, steam(1)), true);
    const revoked = await request('/site-management/draft-lab/teams/s1', DRAFT_GOD_OWNER_ID, 'PUT', { enabled: false });
    assert.equal(revoked.status, 200);
    assert.equal((await request('/draftgod/workspaces', 1)).status, 403);
  } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); f.db.close(); }
});

test('plan validation rejects unknown heroes, other-team pool edits and invalid annotations', () => {
  const f = fixture(); try {
    const save = state => f.store.saveDraft(null, { name: 'Plan', workspaceId: f.a.id, state }, 1);
    const invalid = structuredClone(f.state); invalid.plan.targets = [{ kind: 'ban', heroId: 999, playerId: 6, note: '' }];
    assert.throws(() => save(invalid), /Unknown hero/);
    invalid.plan.targets = [{ kind: 'pick', heroId: 1, playerId: 6, note: '' }];
    assert.throws(() => save(invalid), /selected lineups/);
    invalid.plan.targets = []; invalid.plan.pools = { 6: { include: [1], exclude: [] } };
    assert.throws(() => save(invalid), /your selected players/);
    invalid.plan.pools = {}; invalid.plan.notes = 'x'.repeat(4001);
    assert.throws(() => save(invalid), /Invalid preparation/);
  } finally { f.db.close(); }
});

test('new workspace plans can inherit own-player pool corrections without copying opponent plans or removed players', () => {
  const f = fixture(); try {
    const first = structuredClone(f.state); first.plan.goals = 'An opponent-specific opening';
    first.plan.targets = [{ heroId: 6, kind: 'ban', playerId: 6, note: 'Private scouting note' }];
    first.plan.pools = { 1: { include: [11], exclude: [] }, 2: { include: [12], exclude: [] } };
    f.store.saveDraft(null, { workspaceId: f.a.id, name: 'First plan', state: first }, 1);
    const next = f.store.saveDraft(null, { workspaceId: f.a.id, name: 'Next plan', state: f.state, inheritPools: true }, 1);
    assert.deepEqual(next.state.plan.pools, first.plan.pools);
    assert.equal(next.state.plan.goals, ''); assert.deepEqual(next.state.plan.targets, []);
    f.db.prepare('INSERT INTO PlayerInfo(PlayerId,PlayerName) VALUES(11,?)').run('Stand-in');
    const replacement = structuredClone(f.state); replacement.config.lineups.our[0].id = 11;
    const changed = f.store.saveDraft(null, { workspaceId: f.a.id, name: 'Stand-in plan', state: replacement, inheritPools: true }, 1);
    assert.equal(changed.state.plan.pools[1], undefined);
    assert.deepEqual(changed.state.plan.pools[2], first.plan.pools[2]);
    assert.deepEqual(f.state.plan.pools, {}, 'Creating a plan does not mutate the request object');
  } finally { f.db.close(); }
});

test('captain pool annotations affect availability without fabricating performance, and export contains the chosen plan', () => {
  const f = fixture(); try {
    const data = { heroes: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: `Hero ${i + 1}` })), players: {},
      heroProfiles: { 11: { roles: [5], tags: [] } }, teams: { s1: { name: 'Alpha', games: 0, heroes: {} }, s2: { name: 'Beta', games: 0, heroes: {} } }, matchups: {} };
    for (let id = 1; id <= 10; id++) data.players[id] = { name: `Player ${id}`, games: 0, heroes: [], publicHeroes: [] };
    const plan = { ...emptyDraftPlan(), goals: 'Play for towers', targets: [{ heroId: 11, kind: 'pick', playerId: 1, note: 'Our opener' }], pools: { 1: { include: [11], exclude: [12] } } };
    const applied = applyDraftPlan(data, f.state.config, plan);
    const assignment = assignLineup([{ heroId: 11, playerId: 1 }], f.state.config.lineups.our, applied, 11);
    assert.equal(assignment.valid, true, 'An explicit captain confirmation can override global position hints');
    assert.equal(assignment.assignments[0].games, 0);
    assert.equal(assignment.assignments[0].evidence.score, 0);
    assert.deepEqual(data.players[1].heroes, []);
    assert.ok(analyzeDraft(applied, f.state.config).pressure.our.graph[1].includes(11));
    assert.match(planBrief(data, f.state.config, plan), /Hero 11 · Player 1 — Our opener/);
    assert.equal(planBrief(data, f.state.config, plan).includes('MMR'), false);
  } finally { f.db.close(); }
});

test('API checks current roster access rather than cached flags; members cannot curate global models or grant access', async () => {
  const f = fixture(), app = express(); app.use(express.json());
  app.use((req, res, next) => { req.isAuthenticated = () => Boolean(req.headers['x-user']); req.user = { id: req.headers['x-user'] }; req.session = { canDraftGod: true, isAdmin: true }; next(); });
  app.use('/draftgod', createDraftGodRouter(f.store));
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const root = `http://127.0.0.1:${server.address().port}/draftgod`;
  const request = (path, actor, method = 'GET', body) => fetch(root + path, { method, headers: { 'x-user': steam(actor), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  try {
    const created = await request('/drafts', 1, 'POST', { name: 'Shared plan', workspaceId: f.a.id, state: f.state });
    assert.equal(created.status, 200); const plan = await created.json();
    assert.equal((await request(`/drafts/${plan.id}`, 2)).status, 200);
    assert.equal((await request(`/drafts/${plan.id}`, 6)).status, 404);
    assert.equal((await request('/workspaces', 99)).status, 403);
    const catalog = await (await request(`?workspaceId=${f.b.id}`, 6)).json();
    assert.equal(catalog.ourTeam, 's2'); assert.equal(catalog.opponentTeam, 's1');
    for (const path of ['/heroes/1', '/meta/7.40']) assert.equal((await request(path, 1, 'PUT', {})).status, 403);
    assert.equal((await request(`/workspaces/${f.a.id}/members`, 1, 'PUT', {})).status, 404);
    assert.equal((await request(`/drafts/${plan.id}`, 6, 'DELETE')).status, 404);
    assert.equal((await request('/context', 1, 'POST', { workspaceId: f.b.id, config: f.state.config })).status, 404);
    const read = await request(`/drafts/${plan.id}`, 2); assert.equal(read.headers.get('cache-control'), 'private, no-store');
    f.store.context = () => ({ meta: { overrides: { 'test:0': { transfer: .5, note: 'Owner-only curation note' } } } });
    const context = await (await request('/context', 2, 'POST', { workspaceId: f.a.id, config: f.state.config })).json();
    assert.equal(context.meta.overrides['test:0'].transfer, .5);
    assert.equal(JSON.stringify(context).includes('Owner-only'), false);
  } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); f.db.close(); }
});
