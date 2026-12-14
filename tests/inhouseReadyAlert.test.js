import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {InhouseStore} from '../inhouses/store.js';
import {createInhouseRoutes} from '../routes/inhouseRoutes.js';
import {inhouseFixture, inhousePreviewAdmin} from './helpers/inhouseFixture.js';
import {createReadySound} from '../client/src/utils/inhouseReadySound.js';

function soundFixture() {
  const calls = { contexts: 0, fetches: 0, decodes: 0, starts: 0, stops: 0, disconnects: 0 };
  let enabled = true, blocked = false;
  const context = { state: 'suspended', destination: {}, async resume() { if (blocked) throw Error('Autoplay blocked'); this.state = 'running'; },
    async decodeAudioData() { calls.decodes++; return {}; },
    createBufferSource: () => ({ connect() {}, start() { calls.starts++; }, stop() { calls.stops++; }, disconnect() { calls.disconnects++; } }),
    createGain: () => ({ gain: {}, connect() {}, disconnect() { calls.disconnects++; } }),
  };
  const sound = createReadySound({ createContext: () => { calls.contexts++; return context; },
    fetchImpl: async () => { calls.fetches++; return { ok: true, arrayBuffer: async () => new ArrayBuffer(1) }; }, enabled: () => enabled });
  return { sound, context, calls, mute: () => { enabled = false; sound.stop(); }, block: () => { blocked = true; } };
}

test('ready audio shares a single decoded clip/context and cancels when confirmation or mute arrives', async () => {
  const f = soundFixture();
  assert.equal(await f.sound.prepare(), true);
  assert.equal(f.calls.starts, 0, 'Queue interaction unlocks audio silently');
  assert.equal(await f.sound.play(), true); assert.equal(f.calls.starts, 1);
  f.sound.stop(); assert.equal(f.calls.stops, 1);
  assert.equal(await f.sound.play(), true);
  assert.equal(f.calls.contexts, 1); assert.equal(f.calls.fetches, 1); assert.equal(f.calls.decodes, 1);
  f.mute(); assert.equal(await f.sound.play(), false); assert.equal(f.calls.starts, 2);
  assert.equal(f.calls.stops, 2);
});

test('a late sound download cannot ring after the ready check was cancelled or expired', async () => {
  const f = soundFixture(); let finish;
  f.context.decodeAudioData = () => new Promise(resolve => { finish = resolve; });
  const pending = f.sound.play();
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  f.sound.stop(); finish({});
  assert.equal(await pending, false); assert.equal(f.calls.starts, 0);
  assert.equal(await f.sound.play({isCurrent: () => false}), false, 'The deadline is checked after audio loads');
  assert.equal(f.calls.starts, 0);
});

test('unsupported or blocked audio fails quietly and does not break ready notifications', async () => {
  const f = soundFixture(); f.block();
  assert.equal(await f.sound.play(), false); assert.equal(f.calls.starts, 0);
  const unsupported = createReadySound({createContext: () => null, fetchImpl: () => { throw Error('Should not fetch'); }, enabled: () => true});
  assert.equal(await unsupported.play(), false);
});

test('ready alerts follow authenticated queue reservations, confirmation, cancellation and reconnects over the shared stream', {timeout: 10000}, async () => {
  const f = inhouseFixture(), routes = createInhouseRoutes({store: f.store, api: {}, requireAdmin: inhousePreviewAdmin});
  const abort = new AbortController(); let server;
  try {
    for (let id = 1; id <= 10; id++) f.db.prepare('INSERT INTO InhouseVouches VALUES(?,?,?)').run(id, f.clock(), 99);
    f.join(1);
    const app = express(); app.use(express.json());
    app.use((req, res, next) => {
      const id = req.get('x-test-user'); req.isAuthenticated = () => Boolean(id);
      if (id) req.user = {id: String(76561197960265728n + BigInt(id)),isAdmin:true};
      next();
    });
    app.use('/api/inhouses', routes.publicRoutes);
    server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/inhouses`;
    const request = (path, id) => fetch(base + path, {signal: abort.signal, headers: {'x-test-user': String(id)}});
    async function subscribe(id) {
      const response = await request('/activity/stream', id);
      const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
      return {async player() {
        for (;;) {
          const end = buffer.indexOf('\n\n');
          if (end >= 0) {
            const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            if (frame.startsWith('event: player\n')) return JSON.parse(frame.split('\ndata: ')[1]);
          } else {
            const chunk = await reader.read(); if (chunk.done) throw new Error('Stream closed');
            buffer += decoder.decode(chunk.value, {stream: true});
          }
        }
      }};
    }
    const selected = await subscribe(1), observer = await subscribe(99);
    assert.deepEqual(await selected.player(), {queued: true,activeGameId:null, readyCheck: null});
    assert.deepEqual(await observer.player(), {queued: false,activeGameId:null, readyCheck: null});
    f.advance(30 * 60000);
    f.store.tick();
    const deadline = f.clock() + 120000;
    assert.deepEqual((await selected.player()).queueCheck, {deadline});
    assert.equal((await (await request('/activity?playerId=1', 99)).json()).player.queueCheck, undefined);
    const confirm = id => fetch(base + '/queue/confirm', {method: 'POST', signal: abort.signal,
      headers: {'x-test-user': String(id),'Content-Type': 'application/json'},body: JSON.stringify({deadline})});
    assert.equal((await confirm(99)).status, 409);
    assert.equal((await confirm(1)).status, 200);
    assert.deepEqual(await selected.player(), {queued: true,activeGameId:null, readyCheck: null});
    for (let id = 2; id <= 10; id++) f.join(id);
    const gameId = f.store.rawGame(1).InhouseId;
    const alert = {queued: false,activeGameId:gameId, readyCheck: {gameId, deadline: f.clock() + 60000}};
    assert.deepEqual(await selected.player(), alert);
    assert.deepEqual((await (await request('/activity?playerId=1', 99)).json()).player, {queued: false,activeGameId:null, readyCheck: null});
    f.store.ready(gameId, 1);
    assert.deepEqual(await selected.player(), {queued: false,activeGameId:gameId, readyCheck: null}, 'Acknowledgement clears the private alert even if the public summary is unchanged');
    const confirmed = await subscribe(1), unconfirmed = await subscribe(2);
    assert.equal((await confirmed.player()).readyCheck, null);
    assert.deepEqual(await unconfirmed.player(), alert);
    const workerStore = new InhouseStore(f.db, {clock: f.clock});
    workerStore.cancel(gameId, 'Cancel ready check', 99);
    assert.deepEqual(await unconfirmed.player(), {queued: false,activeGameId:null, readyCheck: null}, 'Changes from the separate worker reach the existing connection');
    for (let id = 1; id <= 10; id++) f.join(id);
    assert.ok(f.store.playerActivity(2).readyCheck);
    f.advance(60001);
    assert.equal(f.store.playerActivity(2).readyCheck, null, 'Expired ready checks cannot trigger an alert on reconnect');
  } finally {
    abort.abort(); routes.stream.close(); server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    f.close();
  }
});
