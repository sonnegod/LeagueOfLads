import express from 'express';
import { checkDraftGodOwner, canUseDraftGod, draftPlayerId, isDraftGodOwner } from '../middleware/checkDraftGod.js';
import { createDraftLiveHub } from '../config/draftLiveHub.js';

const positiveId = value => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

const clientId = value => typeof value === 'string' && /^[\w-]{8,64}$/.test(value) ? value : null;
// Steam persona and avatar of the signed-in player, for "who's here".
function person(req) {
  const photos = Array.isArray(req.user?.photos) ? req.user.photos : [];
  const avatar = [photos[2]?.value, photos[1]?.value, photos[0]?.value].find(url => typeof url === 'string' && /^https:\/\//.test(url)) || null;
  const name = String(req.user?.displayName || '').trim().slice(0, 40) || `Player ${req.draftActor}`;
  return { id: req.draftActor, name, avatar };
}

export function createDraftGodRouter(store, { live = createDraftLiveHub(store) } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!req.isAuthenticated?.() || !req.user) return res.status(401).json({ error: 'Sign in to use Draft Lab' });
    if (!canUseDraftGod(store.db, req.user.id)) return res.status(403).json({ error: 'No draft workspace access' });
    req.draftActor = draftPlayerId(req.user.id); next();
  });
  const handle = fn => (req, res) => {
    try { return res.json(fn(req)); }
    catch (e) {
      if (!e.status) console.error('Draft Lab:', e);
      return res.status(e.status || 500).json({ error: e.status ? e.message : 'Draft Lab data unavailable' });
    }
  };
  const id = req => { const value = positiveId(req.params.id); if (!value) throw Object.assign(new Error('Invalid ID'), { status: 400 }); return value; };
  router.get('/', handle(req => {
    const seasonId = req.query.seasonId === undefined ? null : positiveId(req.query.seasonId);
    if (req.query.seasonId !== undefined && !seasonId) throw Object.assign(new Error('Invalid season'), { status: 400 });
    const owner = isDraftGodOwner(req.user.id);
    const workspaceId = req.query.workspaceId ? positiveId(req.query.workspaceId) : null;
    if (req.query.workspaceId !== undefined && !workspaceId) throw Object.assign(new Error('Invalid workspace'), { status: 400 });
    const workspace = workspaceId ? store.workspaces.access(workspaceId, req.draftActor)
      : owner ? null : store.workspaces.list(req.draftActor)[0];
    if (!owner && seasonId && seasonId !== workspace?.seasonId) throw Object.assign(new Error('Choose your workspace season'), { status: 403 });
    const setup = store.setup(workspace?.seasonId || seasonId);
    return { ...setup, ourTeam: workspace?.teamKey || setup.ourTeam,
      opponentTeam: workspace ? setup.teams.find(t => t.key !== workspace.teamKey)?.key || '' : setup.opponentTeam,
      canManageProfiles: owner };
  }));
  // Access is provisioned per team in site management; nothing here changes who has it.
  router.get('/workspaces', handle(req => ({ workspaces: store.workspaces.list(req.draftActor), canManage: isDraftGodOwner(req.user.id) })));
  router.get('/workspaces/:id/members', handle(req => ({ members: store.workspaces.members(id(req), req.draftActor) })));
  router.get('/players', handle(req => ({ players: store.searchPlayers(req.query.search) })));
  router.post('/context', handle(req => {
    store.workspaces.match(req.body?.workspaceId || null, req.draftActor, req.body?.config || {});
    const context = store.context(req.body?.config);
    if (!isDraftGodOwner(req.user.id)) context.meta.overrides = Object.fromEntries(Object.entries(context.meta.overrides).map(([key, value]) => [key, { transfer: value.transfer }]));
    return context;
  }));
  router.get('/drafts', handle(req => ({ drafts: store.listDrafts(req.draftActor, req.query.workspaceId === undefined ? undefined : Number(req.query.workspaceId)) })));
  router.post('/drafts', handle(req => store.saveDraft(null, req.body, req.draftActor)));
  router.get('/drafts/:id', handle(req => store.getDraft(id(req), req.draftActor)));
  router.patch('/drafts/:id', handle(req => {
    const draft = store.saveDraft(id(req), req.body, req.draftActor);
    live.publish(draft, { by: person(req) }); return draft;
  }));
  router.delete('/drafts/:id', handle(req => { const draftId = id(req); store.deleteDraft(draftId, req.draftActor); live.deleted(draftId, person(req)); return { success: true }; }));
  // Live co-editing: changes since the sender's last version, applied to the current one and sent to
  // everyone else in the plan, plus the SSE stream that carries them and who is here.
  router.post('/drafts/:id/changes', handle(req => {
    const draft = store.applyDraftChanges(id(req), req.body?.ops, req.draftActor);
    live.publish(draft, { clientId: clientId(req.body?.clientId), by: person(req) }); return draft;
  }));
  router.post('/drafts/:id/activity', handle(req => ({ present: live.activity(id(req), req.draftActor, clientId(req.body?.clientId), req.body?.tab) })));
  router.get('/drafts/:id/stream', (req, res) => {
    try {
      const { name, avatar } = person(req);
      return live.subscribe(req, res, { draftId: id(req), actor: req.draftActor, clientId: clientId(req.query.clientId), name, avatar });
    } catch (e) { return res.status(e.status || 500).json({ error: e.status ? e.message : 'Live plan updates unavailable' }); }
  });
  router.put('/heroes/:id', checkDraftGodOwner, handle(req => ({ profile: store.saveHeroProfile(id(req), req.body) })));
  router.put('/meta/:patch', checkDraftGodOwner, handle(req => store.saveMetaOverride(req.params.patch, req.body)));
  return router;
}
