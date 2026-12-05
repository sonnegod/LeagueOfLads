import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import express from 'express';
import { readFileSync } from 'node:fs';
import DraftGodStore from '../config/draftGodStore.js';
import { createDraftGodRouter } from '../routes/draftGodRoutes.js';
import { createDraftLiveHub } from '../config/draftLiveHub.js';
import { DRAFT_GOD_OWNER_ID } from '../middleware/checkDraftGod.js';
import { DEFAULT_FORMAT } from '../shared/draftModel.js';
import { emptyDraftPlan } from '../shared/draftPlan.js';
import { applyDraftOps, diffDraft } from '../shared/draftSync.js';

const config = { seasonId: 1, ourTeam: 's1', opponentTeam: 's2', radiant: true, firstPick: true, asOf: '2026-01-03T00:00:00Z', format: DEFAULT_FORMAT,
  lineups: { our: [1, 2, 3, 4, 5].map(id => ({ id, role: id })), opponent: [6, 7, 8, 9, 10].map(id => ({ id, role: id - 5 })) } };
const draft = (plan = {}) => ({ name: 'Plan', state: { version: 1, config, plan: { ...emptyDraftPlan(), ...plan }, board: [], undo: [], redo: [] } });
const target = (heroId, kind = 'pick', extra = {}) => ({ heroId, kind, phase: 'early', playerId: null, note: '', ...extra });
const edit = (doc, fn) => { const next = structuredClone(doc); fn(next); return next; };
// What the server holds after both people push their edits, made from the same version, in order.
const merge = (base, ...edits) => edits.reduce((current, mine) => applyDraftOps(current, diffDraft(base, mine) || {}), base);

test('edits to different parts of a plan from the same version both survive', () => {
  const base = draft({ targets: [target(1), target(2, 'ban')], goals: 'Old goals' });
  const alice = edit(base, d => { d.state.plan.goals = 'Lane hard'; d.state.plan.targets.push(target(3)); });
  const bob = edit(base, d => { d.state.plan.notes = 'Watch Pango'; d.state.plan.targets.push(target(4, 'ban')); d.state.board = [{ heroId: 9, playerId: null }]; d.state.undo = [[]]; });
  const result = merge(base, alice, bob);
  assert.equal(result.state.plan.goals, 'Lane hard');
  assert.equal(result.state.plan.notes, 'Watch Pango');
  assert.deepEqual(result.state.plan.targets.map(t => t.heroId).sort(), [1, 2, 3, 4]);
  assert.deepEqual(result.state.board, [{ heroId: 9, playerId: null }]);
  assert.deepEqual(result.state.undo, [[]]);
});

test('same field: last one wins for that field only; removals, notes and pools merge per hero and per player', () => {
  const base = draft({ targets: [target(1), target(2), target(3)], pools: { 1: { include: [5], exclude: [] } } });
  const alice = edit(base, d => { d.state.plan.goals = 'Alice'; d.state.plan.targets = d.state.plan.targets.filter(t => t.heroId !== 2); d.state.plan.pools[2] = { include: [7], exclude: [] }; });
  const bob = edit(base, d => { d.state.plan.goals = 'Bob'; d.state.plan.targets[0].note = 'First pick it'; delete d.state.plan.pools[1]; });
  const result = merge(base, alice, bob);
  assert.equal(result.state.plan.goals, 'Bob');
  assert.deepEqual(result.state.plan.targets.map(t => [t.heroId, t.note]), [[1, 'First pick it'], [3, '']]);
  assert.deepEqual(result.state.plan.pools, { 2: { include: [7], exclude: [] } });
});

test('reordering keeps relative order on top of other people\'s additions, and replaying edits is idempotent', () => {
  const base = draft({ targets: [target(1), target(2), target(3)] });
  const alice = edit(base, d => { d.state.plan.targets = [target(3), target(1), target(2)]; });
  const bob = edit(base, d => { d.state.plan.targets.push(target(4)); });
  const once = merge(base, bob, alice);
  assert.deepEqual(once.state.plan.targets.map(t => t.heroId), [3, 1, 2, 4]);
  const ops = diffDraft(base, alice);
  assert.deepEqual(applyDraftOps(once, ops), once);
  assert.equal(diffDraft(base, structuredClone(base)), null);
  assert.equal(merge(base, edit(base, d => { d.name = 'Renamed'; })).name, 'Renamed');
});

test('malformed operations are rejected before the plan is validated', () => {
  const base = draft();
  for (const ops of [null, [], { name: 5 }, { board: { board: 'x' } }, { plan: { upsertTargets: 'x' } }, { plan: { pools: [] } }])
    assert.throws(() => applyDraftOps(base, ops), { status: 400 });
});

function fixture() {
  const db = new Database(':memory:'); db.exec(readFileSync(new URL('../scripts/db/ladsData.schema.sql', import.meta.url), 'utf8'));
  db.exec(`INSERT INTO LeagueSeasons(SeasonId,LeagueName,Status,CreatedAt,UpdatedAt) VALUES(1,'Test','active','now','now');
    INSERT INTO SeasonTeams(TeamSubmissionId,SeasonId,TeamName,CaptainId,SubmittedAt,UpdatedAt) VALUES(1,1,'Alpha',1,'now','now'),(2,1,'Beta',6,'now','now')`);
  for (const id of [DRAFT_GOD_OWNER_ID, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) db.prepare('INSERT INTO PlayerInfo(PlayerId,PlayerName) VALUES(?,?)').run(id, `Player ${id}`);
  for (let id = 1; id <= 20; id++) db.prepare('INSERT INTO HeroInfo VALUES(?,?)').run(id, `Hero ${id}`);
  for (const id of [1, 2, 3, 4, 5]) db.prepare("INSERT INTO TeamRosterPlayers VALUES(1,?,?,'now')").run(id, id - 1);
  const store = new DraftGodStore(db);
  store.workspaces.provision('s1', true);
  const workspaceId = store.workspaces.list(DRAFT_GOD_OWNER_ID)[0].id;
  const plan = store.saveDraft(null, { workspaceId, name: 'Shared plan', state: draft().state }, 1);
  return { db, store, plan };
}
const steam = id => String(76561197960265728n + BigInt(id));

// An SSE reader that keeps every event seen; `until` waits for a condition on them.
function sse(response) {
  const reader = response.body.getReader(), decoder = new TextDecoder(), seen = [];
  let buffer = '';
  return { seen, cancel: () => reader.cancel().catch(() => {}), async until(check) {
    while (!check(seen)) {
      const { value, done } = await reader.read(); if (done) throw new Error('Stream ended');
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const chunk = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(chunk)?.[1], data = /^data: (.*)$/m.exec(chunk)?.[1];
        if (event) seen.push({ event, data: JSON.parse(data) });
      }
    }
    return seen;
  } };
}

test('live room: teammates see each other with avatars, get each other\'s changes, and lose the stream with their access', async () => {
  const f = fixture(), live = createDraftLiveHub(f.store, { heartbeatMs: 50 }), app = express(); app.use(express.json());
  app.use((req, res, next) => {
    const id = Number(req.headers['x-user']); req.isAuthenticated = () => Boolean(id);
    req.user = id ? { id: steam(id), displayName: `Steam ${id}`, photos: [{ value: `https://avatars.example/${id}.jpg` }, { value: 'http://insecure' }] } : null; next();
  });
  app.use('/draftgod', createDraftGodRouter(f.store, { live }));
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const root = `http://127.0.0.1:${server.address().port}/draftgod`;
  const call = (path, actor, method = 'GET', body) => fetch(root + path, { method, headers: { 'x-user': String(actor), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const streams = [];
  try {
    const aliceResponse = await call(`/drafts/${f.plan.id}/stream?clientId=alice-tab-1`, 1);
    assert.match(aliceResponse.headers.get('content-type'), /^text\/event-stream/);
    const alice = sse(aliceResponse); streams.push(alice);
    await alice.until(seen => seen.some(e => e.event === 'presence'));
    assert.equal(alice.seen[0].event, 'change', 'Catch-up version on connect');
    const bob = sse(await call(`/drafts/${f.plan.id}/stream?clientId=bob-tab-1`, 2)); streams.push(bob);
    const joined = await alice.until(seen => seen.some(e => e.event === 'presence' && e.data.people.length === 2));
    assert.deepEqual(joined.filter(e => e.event === 'presence').at(-1).data.people.map(p => [p.id, p.name, p.avatar]), [[1, 'Steam 1', 'https://avatars.example/1.jpg'], [2, 'Steam 2', 'https://avatars.example/2.jpg']]);
    assert.equal((await call(`/drafts/${f.plan.id}/activity`, 2, 'POST', { clientId: 'bob-tab-1', tab: 'practice' })).status, 200);
    const moved = await alice.until(seen => seen.some(e => e.event === 'presence' && e.data.people.find(p => p.id === 2)?.tab === 'practice'));
    assert.ok(moved.length);
    assert.equal((await call(`/drafts/${f.plan.id}/activity`, 2, 'POST', { clientId: 'bob-tab-1', tab: 'nowhere' })).status, 400);

    // Bob's change goes to Alice, tagged with who made it; Bob's own tab knows it by its client ID.
    const base = draft();
    const ops = diffDraft({ name: f.plan.name, state: f.plan.state }, edit({ name: f.plan.name, state: f.plan.state }, d => { d.state.plan.goals = 'From Bob'; }));
    const saved = await (await call(`/drafts/${f.plan.id}/changes`, 2, 'POST', { ops, clientId: 'bob-tab-1' })).json();
    assert.equal(saved.state.plan.goals, 'From Bob');
    const change = await alice.until(seen => seen.some(e => e.event === 'change' && e.data.revision === saved.revision));
    const message = change.find(e => e.event === 'change' && e.data.revision === saved.revision).data;
    assert.equal(message.clientId, 'bob-tab-1'); assert.equal(message.by.name, 'Steam 2'); assert.equal(message.state.plan.goals, 'From Bob');
    // Alice's edit from the older version still merges instead of conflicting.
    const aliceOps = diffDraft(base, edit(base, d => { d.state.plan.notes = 'From Alice'; }));
    const merged = await (await call(`/drafts/${f.plan.id}/changes`, 1, 'POST', { ops: aliceOps, clientId: 'alice-tab-1' })).json();
    assert.deepEqual([merged.state.plan.goals, merged.state.plan.notes], ['From Bob', 'From Alice']);
    assert.equal((await call(`/drafts/${f.plan.id}/changes`, 1, 'POST', { ops: { plan: { upsertTargets: [{ target: { heroId: 999, kind: 'pick' } }] } } })).status, 400);
    // Outsiders cannot listen in; a player who leaves the roster is dropped at the next heartbeat.
    assert.equal((await call(`/drafts/${f.plan.id}/stream?clientId=eve-tab-1`, 6)).status, 403);
    f.db.prepare('DELETE FROM TeamRosterPlayers WHERE PlayerId=2').run();
    const dropped = await bob.until(seen => seen.some(e => e.event === 'closed'));
    assert.equal(dropped.find(e => e.event === 'closed').data.reason, 'access');
    await alice.until(seen => seen.filter(e => e.event === 'presence').at(-1)?.data.people.length === 1);
    // Deleting the plan tells everyone still in it.
    assert.equal((await call(`/drafts/${f.plan.id}`, 1, 'DELETE')).status, 200);
    const gone = await alice.until(seen => seen.some(e => e.event === 'deleted'));
    assert.equal(gone.find(e => e.event === 'deleted').data.by.name, 'Steam 1');
  } finally {
    for (const s of streams) await s.cancel();
    live.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); f.db.close();
  }
});
