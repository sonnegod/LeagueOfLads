import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createInhouseRoutes} from '../routes/inhouseRoutes.js';
import {inhouseFixture} from './helpers/inhouseFixture.js';

test('the admin restart protects games and holds matchmaking while PM2 restarts the worker', async () => {
  const f = inhouseFixture({bots:1});
  let server;
  let restarts = 0;
  let failRestart = false;
  const admin = (req, res, next) => req.user?.id === '76561197960265827' ? next() : res.sendStatus(403);
  const routes = createInhouseRoutes({store:f.store, requireAdmin:admin, restartWorker:async () => {
    restarts++;
    if (failRestart) throw Object.assign(new Error('PM2 unavailable'), {code:'ENOENT'});
    // A bot might reconnect while PM2 is about to stop the process.
    f.store.updateBot(1, {steamId:'76561197960266729', status:'idle'});
    assert.equal(f.store.availableBot(), null);
  }});

  try {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const id = req.get('x-test-player');
      req.isAuthenticated = () => Boolean(id);
      if (id) req.user = {id:String(76561197960265728n + BigInt(id))};
      next();
    });
    app.use('/admin/inhouses', admin, routes.adminRoutes);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/admin/inhouses`;
    const headers = id => ({'Content-Type':'application/json', 'x-test-player':String(id)});
    const restart = (id = 99) => fetch(`${base}/worker/restart`, {method:'POST', headers:headers(id), body:'{}'});
    const status = async () => (await fetch(`${base}/status`, {headers:headers(99)})).json();

    assert.equal((await restart(2)).status, 403);
    assert.equal((await restart()).status, 409, 'An idle bot can already host games');
    const vouch = f.db.prepare('INSERT INTO InhouseVouches VALUES(?,?,99)');
    for (let id = 1; id <= 11; id++) vouch.run(id, f.clock());
    const gameId = f.ten();
    f.join(11);
    f.store.updateBot(1, {steamId:'76561197960266729', status:'offline'});
    assert.equal((await restart()).status, 409, 'An offline bot still has a reserved game');
    assert.equal(restarts, 0);

    f.store.cancel(gameId, 'Restart test', 99);
    f.store.releaseBot(1, gameId);
    const response = await restart();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).restarted, true);
    assert.equal((await status()).workerRestart.until, f.clock() + 30_000);
    assert.equal(f.store.queueSummary().count, 1);
    assert.equal(f.store.auditLog().find(entry => entry.action === 'worker-restart-requested').actorId, 99);
    assert.equal((await restart()).status, 409);
    assert.equal(restarts, 1);
    f.advance(30_000);
    assert.equal(f.store.availableBot().BotId, 1);

    f.store.updateBot(1, {steamId:'76561197960266729', status:'offline'});
    failRestart = true;
    assert.equal((await restart()).status, 502);
    assert.equal((await restart()).status, 409);
    assert.equal(restarts, 2);
  } finally {
    routes.stream.close();
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    f.close();
  }
});
