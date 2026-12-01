import express from 'express';
import { checkDraftGodOwner, canUseDraftGod, draftPlayerId, isDraftGodOwner } from '../middleware/checkDraftGod.js';

const positiveId = value => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

export function createDraftGodRouter(store) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!req.isAuthenticated?.() || !req.user) return res.status(401).json({ error: 'Sign in to use Draft God' });
    if (!canUseDraftGod(store.db, req.user.id)) return res.status(403).json({ error: 'No draft workspace access' });
    req.draftActor = draftPlayerId(req.user.id); next();
  });
  const handle = fn => (req, res) => {
    try { return res.json(fn(req)); }
    catch (e) {
      if (!e.status) console.error('Draft God:', e);
      return res.status(e.status || 500).json({ error: e.status ? e.message : 'Draft God data unavailable' });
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
  router.get('/workspaces', handle(req => ({ workspaces: store.workspaces.list(req.draftActor), canManage: isDraftGodOwner(req.user.id) })));
  router.post('/workspaces', checkDraftGodOwner, handle(req => {
    const season = store.getSeason(positiveId(req.body?.seasonId));
    const team = store.teams(season).find(t => t.key === req.body?.teamKey);
    if (!team) throw Object.assign(new Error('Choose a team from the season'), { status: 400 });
    return { workspace: store.workspaces.create(season.SeasonId, team, req.draftActor) };
  }));
  router.get('/workspaces/:id/members', handle(req => ({ members: store.workspaces.members(id(req), req.draftActor) })));
  router.put('/workspaces/:id/members', checkDraftGodOwner, handle(req => ({ members: store.workspaces.setMember(id(req), req.draftActor, req.body?.playerId, req.body?.role) })));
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
  router.patch('/drafts/:id', handle(req => store.saveDraft(id(req), req.body, req.draftActor)));
  router.delete('/drafts/:id', handle(req => { store.deleteDraft(id(req), req.draftActor); return { success: true }; }));
  router.put('/heroes/:id', checkDraftGodOwner, handle(req => ({ profile: store.saveHeroProfile(id(req), req.body) })));
  router.put('/meta/:patch', checkDraftGodOwner, handle(req => store.saveMetaOverride(req.params.patch, req.body)));
  return router;
}
