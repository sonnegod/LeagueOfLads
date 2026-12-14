import express from 'express';
import {requestAccountId} from './utility/requestAccountId.js';
import {fail, positiveId} from '../inhouses/store.js';
import {createInhouseActivityStream} from '../inhouses/activityStream.js';
import {visibleSnapshot,visibleActivity,canKeepInhouseStream} from '../inhouses/visibility.js';
import {createInhouseAccessStream} from '../inhouses/accessStream.js';
import {canJoinInhouseQueue, isInhousePublic} from '../shared/inhouseAvailability.js';

const endpoint = fn => async (req, res) => {
  try {await fn(req, res);}
  catch (error) {
    if (res.headersSent) return res.end();
    if (error.status) return res.status(error.status).json({error: error.message});
    if (String(error.code).startsWith('SQLITE_BUSY')) return res.status(503).json({error: 'Inhouses are busy. Please try again.'});
    console.error('Inhouse request failed:', error.code || 'internal');
    return res.status(500).json({error: 'Unable to update inhouses. Please try again.'});
  }
};

// Revision checks are cheap and local. Both the web process and separate worker
// update the same revision in their transactions; one read fans out to viewers.
export function createInhouseStream(store, {intervalMs = 1000, maxClients = 250} = {}) {
  const clients = new Map();
  let timer = null, revision = -1, snapshot = null, pulses = 0;
  function write(res, data) {
    try {if (res.destroyed || res.writableEnded || !res.write(data)) res.destroy();}
    catch {res.destroy();}
  }
  function refresh() {
    const next = store.revision();
    if (next !== revision || !snapshot) {snapshot = store.snapshot(); revision = snapshot.revision; return true;}
    return false;
  }
  function stateFrame(viewer) {
    // Cached data may outlive its last viewer. Always timestamp a new delivery
    // now so reconnecting clients don't move deadline clocks into the past.
    const workerRestart = viewer.restartSupported ? {workerRestart: {until: store.workerRestartUntil()}} : {};
    return `id: ${revision}\nevent: state\ndata: ${JSON.stringify({...visibleSnapshot(snapshot,viewer), ...workerRestart, access: store.access.permissions(viewer.playerId), serverNow: store.clock()})}\n\n`;
  }
  function poll() {
    try {
      if (refresh()) {for (const [res,viewer] of clients) {
        write(res, stateFrame(viewer));
        if(!canKeepInhouseStream(snapshot,viewer))res.end();
      }}
      else if (++pulses % 15 === 0) for (const res of clients.keys()) write(res, ': heartbeat\n\n');
    } catch {for (const res of clients.keys()) res.destroy();}
  }
  return {
    subscribe(req, res, viewer={administrator:true}) {
      if (clients.size >= maxClients) return res.status(503).json({error: 'Live inhouse updates are busy'});
      refresh();
      res.set({'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store, no-transform',
        'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'});
      res.socket?.setNoDelay(true); res.socket?.setTimeout(0); res.flushHeaders();
      clients.set(res,viewer);
      const remove = () => {clients.delete(res); if (!clients.size) {clearInterval(timer); timer = null;}};
      res.once('close', remove);
      write(res, 'retry: 2000\n\n'); write(res, stateFrame(viewer));
      if (!timer && clients.size) {timer = setInterval(poll, intervalMs); timer.unref?.();}
    },
    close() {clearInterval(timer); timer = null; for (const res of clients.keys()) res.end(); clients.clear();},
  };
}

export function createInhouseRoutes({store, requireAdmin, restartWorker, playerName = (id, req) => req.user?.displayName || `Player ${id}`,
  isOfficialTicket = () => false, isAdmin = req=>Boolean(req.admin||req.user?.isAdmin)}) {
  const publicRoutes = express.Router(), adminRoutes = express.Router();
  const stream = createInhouseStream(store);
  const activity = createInhouseActivityStream(store);
  const accessStream = createInhouseAccessStream(store);
  for (const router of [publicRoutes, adminRoutes]) router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) return res.status(415).json({error: 'Send application/json'});
    return next();
  });
  const viewer=req=>({playerId:Number(requestAccountId(req))||null,administrator:req.inhouseAdmin===true&&store.settings().availability!=='closed'});
  const canViewAllGames = req => isInhousePublic(store.settings().availability) || viewer(req).administrator;
  const signedIn = (req, res, next) => {
    const id = requestAccountId(req);
    if (!id || Number(id) > 4294967294) return res.status(401).json({error: 'Sign in with Steam to queue'});
    req.inhousePlayerId = Number(id);
    return next();
  };
  // Management is independent of player availability. Closing the queue must
  // not lock community managers out of maintaining the whitelist.
  publicRoutes.get('/management/access', signedIn, endpoint((req, res) => {
    store.access.requireManager(req.inhousePlayerId);
    res.json({version: store.access.version(), permissions: store.access.permissions(req.inhousePlayerId)});
  }));
  publicRoutes.get('/management/stream', signedIn, endpoint((req, res) => accessStream.subscribe(req, res, req.inhousePlayerId)));
  publicRoutes.get('/management/vouches', signedIn, endpoint((req, res) =>
    res.json(store.access.list('vouches', req.inhousePlayerId, req.query))));
  for (const [method, enabled] of [['put', true], ['delete', false]]) {
    publicRoutes[method]('/management/vouches/:playerId', signedIn, endpoint((req, res) =>
      res.json(store.access.change('vouches', req.params.playerId, enabled, req.inhousePlayerId))));
    adminRoutes[method]('/community-managers/:playerId', signedIn, endpoint((req, res) =>
      res.json(store.access.change('managers', req.params.playerId, enabled, req.inhousePlayerId))));
  }
  adminRoutes.get('/community-managers', signedIn, endpoint((req, res) =>
    res.json(store.access.list('managers', req.inhousePlayerId, req.query))));
  publicRoutes.get('/availability',endpoint((req,res)=>{
    const participation=store.participation(requestAccountId(req)),availability=store.settings().availability;
    const permissions = store.access.permissions(requestAccountId(req));
    const canAccess=availability==='closed'?Boolean(participation.activeGameId):isAdmin(req)||isInhousePublic(availability)||participation.hasHistory;
    return res.json({...permissions,availability,activeGameId:participation.activeGameId,hasHistory:participation.hasHistory,canAccess,
      canQueue: permissions.canQueue && canJoinInhouseQueue(availability, isAdmin(req))});
  }));
  publicRoutes.use((req,res,next)=>{
    req.inhouseAdmin=isAdmin(req);
    const availability=store.settings().availability,participation=store.participation(requestAccountId(req));
    if(availability==='closed'&&!participation.activeGameId)return res.status(403).json({error:'Inhouses are closed'});
    // Existing players keep their game and postgame report when access closes.
    // Joining a private queue still always requires an administrator.
    if(req.inhouseAdmin||isInhousePublic(availability)||!(req.method==='POST'&&req.path==='/queue')&&participation.hasHistory)return next();
    return requireAdmin(req,res,()=>{req.inhouseAdmin=true;next();});
  });
  publicRoutes.get('/state', endpoint((req, res) => res.json({...visibleSnapshot(store.snapshot(),viewer(req)), access: store.access.permissions(requestAccountId(req))})));
  publicRoutes.get('/queue', endpoint((req, res) => res.json(canViewAllGames(req)?store.queueSummary():{count:0,players:[]})));
  function activityRoom(req) {
    const playerId = requestAccountId(req);
    if (req.query.gameId === undefined) return {gameId: null, playerId: playerId ? Number(playerId) : null};
    if (!playerId) fail('Sign in to view lobby chat', 401);
    return {gameId: positiveId(req.query.gameId, 'inhouse'), playerId: Number(playerId),administrator:viewer(req).administrator};
  }
  publicRoutes.get('/activity', endpoint((req, res) => {
    const room = activityRoom(req);
    const player=store.playerActivity(room.playerId);
    res.json({queue: visibleActivity(store.activitySummary(),player,viewer(req).administrator), player,
      ...(room.gameId ? {chat: store.readChat(room.gameId, room.playerId)} : {})});
  }));
  publicRoutes.get('/activity/stream', endpoint((req, res) => activity.subscribe(req, res, {...activityRoom(req),administrator:viewer(req).administrator})));
  publicRoutes.get('/stream', endpoint((req, res) => stream.subscribe(req, res,viewer(req))));
  publicRoutes.get('/games', endpoint((req, res) => res.json({games: store.history(req.query.before === undefined ? undefined : positiveId(req.query.before, 'history cursor'),
    canViewAllGames(req)?null:viewer(req).playerId)})));
  publicRoutes.get('/games/:id', endpoint((req, res) => {
    const id=positiveId(req.params.id);
    if(!canViewAllGames(req))store.chatAccess(id,viewer(req).playerId);
    res.json({game:store.game(id)});
  }));
  publicRoutes.get('/me', signedIn, endpoint((req, res) => res.json({player: store.profile(req.inhousePlayerId, playerName(req.inhousePlayerId, req))})));
  publicRoutes.put('/preferences', signedIn, endpoint((req, res) => res.json({player: store.preferences(req.inhousePlayerId, req.body || {}, playerName(req.inhousePlayerId, req))})));
  publicRoutes.post('/preferences/dismiss', signedIn, endpoint((req, res) => res.json({player: store.dismissPreferencesPrompt(req.inhousePlayerId, playerName(req.inhousePlayerId, req))})));
  publicRoutes.post('/queue', signedIn, endpoint((req, res) => res.json(store.join(req.inhousePlayerId, req.body || {}, playerName(req.inhousePlayerId, req)))));
  publicRoutes.post('/queue/confirm', signedIn, endpoint((req, res) => res.json(store.confirmQueueCheck(req.inhousePlayerId, req.body?.deadline))));
  publicRoutes.delete('/queue', signedIn, endpoint((req, res) => res.json(store.leave(req.inhousePlayerId))));
  publicRoutes.post('/games/:id/ready', signedIn, endpoint((req, res) => res.json(store.ready(positiveId(req.params.id), req.inhousePlayerId))));
  publicRoutes.put('/games/:id/captain-volunteer', signedIn, endpoint((req, res) =>
    res.json(store.volunteerCaptain(positiveId(req.params.id), req.inhousePlayerId, req.body?.volunteer))));
  publicRoutes.post('/games/:id/pick', signedIn, endpoint((req, res) => res.json(store.pick(positiveId(req.params.id), req.inhousePlayerId, req.body || {}))));
  publicRoutes.post('/games/:id/draft-choice', signedIn, endpoint((req, res) => res.json(store.chooseDraft(positiveId(req.params.id), req.inhousePlayerId, req.body || {}))));
  publicRoutes.post('/games/:id/lobby-choice', signedIn, endpoint((req, res) => res.json(store.chooseLobby(positiveId(req.params.id), req.inhousePlayerId, req.body || {}))));
  publicRoutes.get('/games/:id/chat', signedIn, endpoint((req, res) => res.json(store.readChat(positiveId(req.params.id), req.inhousePlayerId))));
  publicRoutes.get('/games/:id/lobby', signedIn, endpoint((req, res) => res.json(store.lobbyDetails(positiveId(req.params.id), req.inhousePlayerId))));
  publicRoutes.post('/games/:id/reinvite', signedIn, endpoint((req, res) => res.status(202).json(store.requestReinvite(positiveId(req.params.id), req.inhousePlayerId))));
  publicRoutes.post('/games/:id/chat', signedIn, endpoint((req, res) => res.status(201).json(store.postChat(positiveId(req.params.id), req.inhousePlayerId, req.body || {}))));

  // The application mounts this router behind checkAdmin, before the general
  // league/betting mutation hook. Inhouse actions never request betting refresh.
  adminRoutes.get('/status', endpoint((req, res) => res.json({...store.snapshot(), audit: store.auditLog(),
    ...(restartWorker ? {workerRestart: {until: store.workerRestartUntil()}} : {})})));
  adminRoutes.get('/stream',endpoint((req,res)=>stream.subscribe(req,res,{administrator:true,management:true,restartSupported:Boolean(restartWorker)})));
  if (restartWorker) adminRoutes.post('/worker/restart', endpoint(async (req, res) => {
    const actor = requestAccountId(req);
    const until = store.requestWorkerRestart(actor);
    try { await restartWorker(); }
    catch (error) {
      console.error('PM2 inhouse worker restart failed:', error.code || error.signal || 'internal');
      fail('PM2 did not confirm the restart. Check the worker status before trying again.', 502);
    }
    res.json({restarted:true, until});
  }));
  adminRoutes.put('/availability',endpoint((req,res)=>res.json(store.setAvailability(req.body||{},requestAccountId(req)))));
  adminRoutes.delete('/queue', endpoint((req, res) => res.json(store.clearQueue(requestAccountId(req)))));
  adminRoutes.post('/test', endpoint((req, res) => res.json(store.startAdminTest(requestAccountId(req),{playerCount:req.body?.playerCount ?? 2}))));
  adminRoutes.put('/settings', endpoint((req, res) => {
    if (isOfficialTicket(positiveId(req.body?.leagueId, 'inhouse ticket ID'))) fail('Use a dedicated inhouse ticket, separate from official league seasons');
    return res.json({settings: store.saveSettings(req.body || {})});
  }));
  adminRoutes.post('/games/:id/cancel', endpoint((req, res) => res.json(store.cancel(positiveId(req.params.id), req.body?.reason, requestAccountId(req)))));
  adminRoutes.post('/games/:id/link', endpoint(async (req, res) => {
    const id = positiveId(req.params.id), matchId = positiveId(req.body?.matchId, 'match');
    if (typeof req.body?.reason !== 'string' || !req.body.reason.trim()) fail('Enter a reason for correcting the match link');
    const match = store.botMatchResult(matchId);
    if (!match) return res.status(202).json(store.requestBotLookup(id, matchId, req.body.reason, requestAccountId(req)));
    res.json(store.applyMatch(id, match, {correction: true, actorId: requestAccountId(req), reason: req.body.reason}));
  }));
  return {publicRoutes, adminRoutes, stream: {...stream, close() {stream.close(); activity.close(); accessStream.close();}}};
}
