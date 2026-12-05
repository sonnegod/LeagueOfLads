// Live rooms for Draft God plans over SSE: everyone with a plan open gets each saved change and the
// list of who else is in it. Access is rechecked on join, on every heartbeat and before each change
// is sent, so a player who leaves the roster or whose team loses access drops out. In memory: the
// site runs one web process, and every plan write goes through it.
const TABS = new Set(['opponent', 'our', 'practice', 'live', 'owner', 'home']);

export function createDraftLiveHub(store, { heartbeatMs = 15000, maxClients = 300 } = {}) {
  const rooms = new Map();
  let clients = 0;
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  function write(client, value) {
    try { if (client.res.destroyed || client.res.writableEnded || !client.res.write(value)) client.res.destroy(); }
    catch { client.res.destroy(); }
  }
  function allowed(client) {
    try { store.getDraft(client.draftId, client.actor); return true; }
    catch { write(client, frame('closed', { reason: 'access' })); client.res.end(); return false; }
  }
  // One entry per player, however many tabs they have open; the most recently active tab wins.
  function people(room) {
    const byPlayer = new Map();
    for (const c of [...room].sort((a, b) => a.activeAt - b.activeAt)) byPlayer.set(c.actor, { id: c.actor, name: c.name, avatar: c.avatar, tab: c.tab, joinedAt: Math.min(c.joinedAt, byPlayer.get(c.actor)?.joinedAt ?? Infinity) });
    return [...byPlayer.values()].sort((a, b) => a.joinedAt - b.joinedAt);
  }
  function presence(draftId) {
    const room = rooms.get(draftId); if (!room) return;
    const value = frame('presence', { people: people(room) });
    for (const client of room) write(client, value);
  }
  const timer = setInterval(() => {
    const value = frame('heartbeat', { at: Date.now() });
    for (const [draftId, room] of rooms) {
      let dropped = false;
      for (const client of [...room]) { if (allowed(client)) write(client, value); else dropped = true; }
      if (dropped) presence(draftId);
    }
  }, heartbeatMs);
  timer.unref?.();

  return {
    subscribe(req, res, { draftId, actor, clientId, name, avatar }) {
      const draft = store.getDraft(draftId, actor);
      if (clients >= maxClients) return res.status(503).json({ error: 'Live plan updates are busy' });
      res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.socket?.setNoDelay(true); res.socket?.setTimeout(0); res.flushHeaders();
      const now = Date.now();
      const client = { res, draftId, actor, clientId, name, avatar, tab: 'opponent', joinedAt: now, activeAt: now };
      if (!rooms.has(draftId)) rooms.set(draftId, new Set());
      rooms.get(draftId).add(client); clients++;
      // Catch-up for a reconnect: the current version, which the client applies if it is newer.
      write(client, frame('change', { ...draft, clientId: null, by: null }));
      presence(draftId);
      res.once('close', () => {
        const room = rooms.get(draftId);
        if (room?.delete(client)) clients--;
        if (room && !room.size) rooms.delete(draftId); else presence(draftId);
      });
    },
    publish(draft, { clientId = null, by = null } = {}) {
      const room = rooms.get(draft.id); if (!room) return;
      let dropped = false;
      for (const client of [...room]) {
        if (!allowed(client)) { dropped = true; continue; }
        write(client, frame('change', { id: draft.id, revision: draft.revision, name: draft.name, state: draft.state, updatedAt: draft.updatedAt, clientId, by }));
      }
      if (dropped) presence(draft.id);
    },
    // Which part of the plan someone is looking at, shown next to their name.
    activity(draftId, actor, clientId, tab) {
      if (!TABS.has(tab)) throw Object.assign(new Error('Unknown view'), { status: 400 });
      const client = [...(rooms.get(draftId) || [])].find(c => c.clientId === clientId && c.actor === actor);
      if (!client) return false;
      if (client.tab !== tab) { client.tab = tab; client.activeAt = Date.now(); presence(draftId); }
      return true;
    },
    deleted(draftId, by) {
      const room = rooms.get(draftId); if (!room) return;
      for (const client of [...room]) { write(client, frame('deleted', { by })); client.res.end(); }
    },
    close() { clearInterval(timer); for (const room of rooms.values()) for (const client of room) client.res.end(); rooms.clear(); },
  };
}
