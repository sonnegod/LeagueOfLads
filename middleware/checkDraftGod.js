const STEAM_BASE = 76561197960265728n;
export const DRAFT_GOD_OWNER_ID = 49219700;

// DraftAccess(WorkspaceId, PlayerId): who a provisioned workspace currently admits. Only workspaces
// that are not revoked, in the active season, for a sign-up team; members are that team's finalized
// roster (sign-up roster until it is finalized) plus its captain.
export const DRAFT_ACCESS_CTE = `WITH DraftProvisioned AS (
    SELECT w.WorkspaceId,t.TeamSubmissionId,t.CaptainId FROM DraftGodWorkspaces w
    JOIN LeagueSeasons s ON s.SeasonId=w.SeasonId AND s.Status='active'
    JOIN SeasonTeams t ON t.SeasonId=w.SeasonId AND w.TeamKey='s'||t.TeamSubmissionId
    WHERE w.RevokedAt IS NULL),
  DraftAccess AS (
    SELECT p.WorkspaceId,r.PlayerId FROM DraftProvisioned p JOIN TeamRosterPlayers r ON r.TeamSubmissionId=p.TeamSubmissionId
    UNION SELECT p.WorkspaceId,r.PlayerId FROM DraftProvisioned p JOIN SeasonTeamPlayers r ON r.TeamSubmissionId=p.TeamSubmissionId
      WHERE NOT EXISTS(SELECT 1 FROM TeamRosterPlayers x WHERE x.TeamSubmissionId=p.TeamSubmissionId)
    UNION SELECT WorkspaceId,CaptainId FROM DraftProvisioned WHERE CaptainId IS NOT NULL)`;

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
  return Boolean(id && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='DraftGodWorkspaces'").get()
    && db.prepare(`${DRAFT_ACCESS_CTE} SELECT 1 FROM DraftAccess WHERE PlayerId=? LIMIT 1`).get(id));
}

export function checkDraftGodOwner(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  if (!req.isAuthenticated?.() || !req.user) return res.status(401).json({ error: 'Sign in to use Draft Lab' });
  if (!isDraftGodOwner(req.user.id)) return res.status(403).json({ error: 'This Draft Lab tool is restricted to its owner' });
  return next();
}
