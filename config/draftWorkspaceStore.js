import { DRAFT_GOD_OWNER_ID } from '../middleware/checkDraftGod.js';
const fail = (message, status = 403) => { throw Object.assign(new Error(message), { status }); };

export default class DraftWorkspaceStore {
  constructor(db, now = () => Date.now()) {
    this.db = db; this.now = now;
    db.exec(`CREATE TABLE IF NOT EXISTS DraftGodWorkspaces (
      WorkspaceId INTEGER PRIMARY KEY, SeasonId INTEGER NOT NULL, TeamKey TEXT NOT NULL,
      Name TEXT NOT NULL, CreatedAt TEXT NOT NULL, UNIQUE(SeasonId,TeamKey));
      CREATE TABLE IF NOT EXISTS DraftGodWorkspaceMembers (
        WorkspaceId INTEGER NOT NULL REFERENCES DraftGodWorkspaces(WorkspaceId) ON DELETE CASCADE,
        PlayerId INTEGER NOT NULL, Role TEXT NOT NULL CHECK(Role IN ('editor','viewer')),
        PRIMARY KEY(WorkspaceId,PlayerId));
      CREATE UNIQUE INDEX IF NOT EXISTS idx_DraftWorkspace_Editor ON DraftGodWorkspaceMembers(WorkspaceId) WHERE Role='editor';`);
  }
  list(actor) {
    return this.db.prepare(`SELECT w.WorkspaceId id,w.SeasonId seasonId,w.TeamKey teamKey,w.Name name,m.Role role
      FROM DraftGodWorkspaces w LEFT JOIN DraftGodWorkspaceMembers m ON m.WorkspaceId=w.WorkspaceId AND m.PlayerId=?
      WHERE ?=? OR m.PlayerId IS NOT NULL ORDER BY w.WorkspaceId DESC`).all(actor, actor, DRAFT_GOD_OWNER_ID)
      .map(w => ({ ...w, canEdit: actor === DRAFT_GOD_OWNER_ID || w.role === 'editor' }));
  }
  access(id, actor, write = false) {
    if (!id) { if (actor !== DRAFT_GOD_OWNER_ID) fail('Plan not found', 404); return { canEdit: true }; }
    const row = this.list(actor).find(w => w.id === id);
    if (!row) fail('Workspace not found', 404);
    if (write && !row.canEdit) fail('This workspace is view only.');
    return row;
  }
  match(id, actor, config, write = false) {
    const row = this.access(id, actor, write);
    if (id && (row.seasonId !== config.seasonId || row.teamKey !== config.ourTeam)) fail('Choose your workspace team and season.', 400);
    return row;
  }
  create(seasonId, team, actor) {
    if (actor !== DRAFT_GOD_OWNER_ID) fail('Only the workspace owner can create team access.');
    return this.db.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO DraftGodWorkspaces(SeasonId,TeamKey,Name,CreatedAt) VALUES(?,?,?,?)')
        .run(seasonId, team.key, team.name, new Date(this.now()).toISOString());
      const id = this.db.prepare('SELECT WorkspaceId id FROM DraftGodWorkspaces WHERE SeasonId=? AND TeamKey=?').get(seasonId, team.key).id;
      return this.access(id, actor);
    })();
  }
  members(id, actor) {
    this.access(id, actor);
    return this.db.prepare(`SELECT m.PlayerId id,COALESCE(CAST(p.PlayerName AS TEXT),'Player '||m.PlayerId) name,m.Role role
      FROM DraftGodWorkspaceMembers m LEFT JOIN PlayerInfo p USING(PlayerId) WHERE m.WorkspaceId=? ORDER BY m.Role,p.PlayerName`).all(id);
  }
  setMember(id, actor, playerId, role) {
    if (actor !== DRAFT_GOD_OWNER_ID) fail('Only the workspace owner can manage access.');
    this.access(id, actor);
    if (!Number.isSafeInteger(playerId) || playerId <= 0 || !['viewer', 'editor', 'remove'].includes(role)
      || !this.db.prepare('SELECT 1 FROM PlayerInfo WHERE PlayerId=?').get(playerId)) fail('Choose an existing player and access level.', 400);
    this.db.transaction(() => {
      if (role === 'remove') this.db.prepare('DELETE FROM DraftGodWorkspaceMembers WHERE WorkspaceId=? AND PlayerId=?').run(id, playerId);
      else {
        if (role === 'editor') this.db.prepare("UPDATE DraftGodWorkspaceMembers SET Role='viewer' WHERE WorkspaceId=? AND Role='editor'").run(id);
        this.db.prepare('INSERT INTO DraftGodWorkspaceMembers VALUES(?,?,?) ON CONFLICT(WorkspaceId,PlayerId) DO UPDATE SET Role=excluded.Role').run(id, playerId, role);
      }
    })();
    return this.members(id, actor);
  }
}
