const STEAM_BASE = 76561197960265728n;
export const DRAFT_GOD_OWNER_ID = 49219700;

export function isDraftGodOwner(steamId) {
  return typeof steamId === 'string' && /^\d{17}$/.test(steamId)
    && BigInt(steamId) - STEAM_BASE === BigInt(DRAFT_GOD_OWNER_ID);
}

export function draftPlayerId(steamId) {
  if (typeof steamId !== 'string' || !/^\d{17}$/.test(steamId)) return null;
  const id = Number(BigInt(steamId) - STEAM_BASE);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function canUseDraftGod(db, steamId) {
  if (isDraftGodOwner(steamId)) return true;
  const id = draftPlayerId(steamId);
  return Boolean(id && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='DraftGodWorkspaceMembers'").get()
    && db.prepare('SELECT 1 FROM DraftGodWorkspaceMembers WHERE PlayerId=? LIMIT 1').get(id));
}

export function checkDraftGodOwner(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  if (!req.isAuthenticated?.() || !req.user) return res.status(401).json({ error: 'Sign in to use Draft God' });
  if (!isDraftGodOwner(req.user.id)) return res.status(403).json({ error: 'Draft God is restricted to its owner' });
  return next();
}
