import { DRAFT_ACCESS_CTE, DRAFT_GOD_OWNER_ID } from '../middleware/checkDraftGod.js';
const fail = (message, status = 403) => { throw Object.assign(new Error(message), { status }); };

// A workspace is one sign-up team's Draft God access for one season. The site manager provisions
// it; everyone on that team's roster gets it, only while the season is active. Teams cannot
// add, remove or rank members: the roster is the access list.
export default class DraftWorkspaceStore {
  constructor(db, now = () => Date.now()) {
    this.db = db; this.now = now;
    db.exec(`CREATE TABLE IF NOT EXISTS DraftGodWorkspaces (
      WorkspaceId INTEGER PRIMARY KEY, SeasonId INTEGER NOT NULL, TeamKey TEXT NOT NULL,
      Name TEXT NOT NULL, CreatedAt TEXT NOT NULL, RevokedAt TEXT, UNIQUE(SeasonId,TeamKey))`);
    if (!db.pragma('table_info(DraftGodWorkspaces)').some(c => c.name === 'RevokedAt')) db.exec('ALTER TABLE DraftGodWorkspaces ADD COLUMN RevokedAt TEXT');
  }
  list(actor) {
    const owner = actor === DRAFT_GOD_OWNER_ID;
    // The owner also sees revoked and past-season workspaces, read and write, as an archive.
    return this.db.prepare(`${DRAFT_ACCESS_CTE}
      SELECT w.WorkspaceId id,w.SeasonId seasonId,w.TeamKey teamKey,w.Name name,
        (w.RevokedAt IS NULL AND s.Status='active') active
      FROM DraftGodWorkspaces w LEFT JOIN LeagueSeasons s ON s.SeasonId=w.SeasonId
      WHERE ? OR EXISTS(SELECT 1 FROM DraftAccess a WHERE a.WorkspaceId=w.WorkspaceId AND a.PlayerId=?)
      ORDER BY active DESC,w.WorkspaceId DESC`).all(owner ? 1 : 0, actor)
      .map(w => ({ ...w, active: Boolean(w.active), canEdit: true }));
  }
  access(id, actor) {
    if (!id) { if (actor !== DRAFT_GOD_OWNER_ID) fail('Plan not found', 404); return { canEdit: true }; }
    const row = this.list(actor).find(w => w.id === id);
    if (!row) fail('Workspace not found', 404);
    return row;
  }
  match(id, actor, config) {
    const row = this.access(id, actor);
    if (id && (row.seasonId !== config.seasonId || row.teamKey !== config.ourTeam)) fail('Choose your workspace team and season.', 400);
    return row;
  }
  // Read-only: who the roster gives access to.
  members(id, actor) {
    this.access(id, actor);
    return this.db.prepare(`${DRAFT_ACCESS_CTE}
      SELECT a.PlayerId id,COALESCE(CAST(p.PlayerName AS TEXT),'Player '||a.PlayerId) name
      FROM DraftAccess a LEFT JOIN PlayerInfo p USING(PlayerId) WHERE a.WorkspaceId=? ORDER BY name`).all(id);
  }

  // Site management: the active season's sign-up teams and whether each has access.
  provisioning() {
    const season = this.db.prepare(`SELECT SeasonId id,LeagueName name FROM LeagueSeasons WHERE Status='active'
      ORDER BY ExternalLeagueId DESC,SeasonId DESC LIMIT 1`).get();
    if (!season) return { season: null, teams: [] };
    const roster = this.db.prepare(`SELECT r.PlayerId id,COALESCE(CAST(p.PlayerName AS TEXT),'Player '||r.PlayerId) name FROM (
        SELECT PlayerId,Slot FROM TeamRosterPlayers WHERE TeamSubmissionId=@id
        UNION ALL SELECT PlayerId,Slot FROM SeasonTeamPlayers WHERE TeamSubmissionId=@id
          AND NOT EXISTS(SELECT 1 FROM TeamRosterPlayers WHERE TeamSubmissionId=@id)) r
      LEFT JOIN PlayerInfo p USING(PlayerId) ORDER BY r.Slot`);
    const teams = this.db.prepare(`SELECT t.TeamSubmissionId submissionId,CAST(t.TeamName AS TEXT) name,t.CaptainId captainId,
        COALESCE(CAST(c.PlayerName AS TEXT),'Player '||t.CaptainId) captainName,
        w.WorkspaceId workspaceId,w.CreatedAt createdAt,w.RevokedAt revokedAt,
        (SELECT COUNT(*) FROM DraftGodDrafts d WHERE d.WorkspaceId=w.WorkspaceId) plans
      FROM SeasonTeams t LEFT JOIN PlayerInfo c ON c.PlayerId=t.CaptainId
      LEFT JOIN DraftGodWorkspaces w ON w.SeasonId=t.SeasonId AND w.TeamKey='s'||t.TeamSubmissionId
      WHERE t.SeasonId=? ORDER BY t.TeamName COLLATE NOCASE`).all(season.id);
    return { season, teams: teams.map(t => {
      const players = roster.all({ id: t.submissionId });
      if (t.captainId && !players.some(p => p.id === t.captainId)) players.push({ id: t.captainId, name: t.captainName });
      return { key: `s${t.submissionId}`, name: t.name, captain: t.captainId ? { id: t.captainId, name: t.captainName } : null, players,
        provisioned: Boolean(t.workspaceId && !t.revokedAt), provisionedAt: t.revokedAt ? null : t.createdAt, plans: t.plans || 0 };
    }) };
  }
  // Revoking keeps the workspace and its plans, so provisioning the team again restores them.
  provision(teamKey, enabled) {
    if (typeof enabled !== 'boolean') fail('Choose whether the team has access.', 400);
    const { season, teams } = this.provisioning(), team = teams.find(t => t.key === teamKey);
    if (!season) fail('There is no active season.', 409);
    if (!team) fail('Choose a team from the active season.', 400);
    const now = new Date(this.now()).toISOString();
    if (enabled) this.db.prepare(`INSERT INTO DraftGodWorkspaces(SeasonId,TeamKey,Name,CreatedAt) VALUES(?,?,?,?)
      ON CONFLICT(SeasonId,TeamKey) DO UPDATE SET Name=excluded.Name,CreatedAt=CASE WHEN RevokedAt IS NULL THEN CreatedAt ELSE excluded.CreatedAt END,RevokedAt=NULL`)
      .run(season.id, team.key, team.name, now);
    else this.db.prepare('UPDATE DraftGodWorkspaces SET RevokedAt=? WHERE SeasonId=? AND TeamKey=? AND RevokedAt IS NULL').run(now, season.id, team.key);
    return this.provisioning();
  }
}
