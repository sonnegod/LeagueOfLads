import { seedDraftPatches, readDraftMeta } from './draftMeta.js';
import { buildDraftIntelligence } from './draftIntelligence.js';
import { patchAt } from '../shared/metaPolicy.js';
import { DEFAULT_FORMAT, MODEL_VERSION, TRAITS, validateDraftState } from '../shared/draftModel.js';
import { ensureRosterDisplayOrderSchema, readRosterOrder } from './rosterDisplayOrder.js';
import { DraftScoutingReader } from '../analytics/draftScouting.js';
import { rosterEvidence, DRAFT_EVIDENCE_VERSION } from '../shared/draftEvidence.js';
import { buildTeamDraftProfile } from '../shared/draftTendencies.js';
import { buildDraftPositionPhases } from '../shared/draftPositionPhases.js';
import { buildRosterDraftHistory } from '../shared/draftRosterHistory.js';
import { buildBanScouting, buildLeagueWindow } from '../shared/draftBanScouting.js';
import { toHeroSlug } from './heroNames.js';
import DraftWorkspaceStore from './draftWorkspaceStore.js';
import { DRAFT_GOD_OWNER_ID } from '../middleware/checkDraftGod.js';
import { emptyDraftPlan } from '../shared/draftPlan.js';
import { applyDraftOps } from '../shared/draftSync.js';
import { attachSeries } from '../shared/draftSeries.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
// Roster draft history (previous drafts, pick phases, pick & ban rates, ban scouting) covers this
// season and the one before it: seasons run three to four months and rosters change between them.
export const DRAFT_HISTORY_SEASONS = 2;
export function recentLeagueHistory(history, seasonLeague) {
  const leagues = [...new Set(history.raw.map(m => m.leagueId).filter(Number.isSafeInteger))]
    .filter(id => !seasonLeague || id <= seasonLeague).sort((a, b) => b - a).slice(0, DRAFT_HISTORY_SEASONS);
  const keep = new Set(leagues);
  return { ...history, raw: history.raw.filter(m => keep.has(m.leagueId)), currentLeague: seasonLeague || leagues[0] || null, draftLeagues: leagues };
}
export default class DraftGodStore {
  constructor(db, { now = () => Date.now(), scouting = new DraftScoutingReader({ now }) } = {}) {
    this.db = db; this.now = now; this.scouting = scouting;
    ensureRosterDisplayOrderSchema(db);
    seedDraftPatches(db);
    db.exec(`CREATE TABLE IF NOT EXISTS DraftGodDrafts (
      DraftId INTEGER PRIMARY KEY AUTOINCREMENT, Name TEXT NOT NULL,
      StateJson TEXT NOT NULL, Revision INTEGER NOT NULL DEFAULT 1,
      CreatedAt TEXT NOT NULL, UpdatedAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS DraftGodHeroProfiles (
        HeroId INTEGER PRIMARY KEY REFERENCES HeroInfo(HeroId), RolesJson TEXT NOT NULL,
        TagsJson TEXT NOT NULL, UpdatedAt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_PickInfo_MatchId ON PickInfo(MatchId);
      CREATE INDEX IF NOT EXISTS idx_MatchLeague_LeagueId_MatchId ON MatchLeague(LeagueId, MatchId);
      CREATE INDEX IF NOT EXISTS idx_MatchPlayer_MatchId_PlayerId ON MatchPlayer(MatchId, PlayerId);
      CREATE INDEX IF NOT EXISTS idx_MatchTeamPlayer_MatchId_PlayerId_TeamId ON MatchTeamPlayer(MatchId, PlayerId, TeamId);`);
    this.workspaces = new DraftWorkspaceStore(db, now);
    if (!db.pragma('table_info(DraftGodDrafts)').some(c => c.name === 'WorkspaceId')) {
      db.exec('ALTER TABLE DraftGodDrafts ADD COLUMN WorkspaceId INTEGER REFERENCES DraftGodWorkspaces(WorkspaceId)');
    }
  }

  getSeason(id) {
    const season = this.db.prepare('SELECT * FROM LeagueSeasons WHERE SeasonId = ?').get(id);
    if (!season) fail('Season not found', 404);
    return season;
  }

  teams(season) {
    const submissions = this.db.prepare(`SELECT t.TeamSubmissionId, t.TeamName, t.ExternalTeamId,
      g.GroupName FROM SeasonTeams t LEFT JOIN SeasonGroups g ON g.GroupId = t.GroupId
      WHERE t.SeasonId = ? ORDER BY g.SortOrder, t.TeamName COLLATE NOCASE`).all(season.SeasonId);
    const list = submissions.map(t => ({ key: `s${t.TeamSubmissionId}`, name: t.TeamName,
      teamId: t.ExternalTeamId, submissionId: t.TeamSubmissionId, group: t.GroupName || '' }));
    if (season.ExternalLeagueId) {
      const matched = this.db.prepare(`SELECT ids.TeamId,
        COALESCE(n.DisplayName, r.DisplayName, ti.TeamName, 'Team ' || ids.TeamId) TeamName,
        g.GroupName FROM (SELECT TeamRad TeamId FROM MatchTeam m JOIN MatchLeague ml ON ml.MatchId = m.MatchId WHERE ml.LeagueId = ?
        UNION SELECT TeamDire FROM MatchTeam m JOIN MatchLeague ml ON ml.MatchId = m.MatchId WHERE ml.LeagueId = ?) ids
        LEFT JOIN TeamInfo ti ON ti.TeamId = ids.TeamId
        LEFT JOIN LeagueTeamNames n ON n.TeamId = ids.TeamId AND n.LeagueId = ?
        LEFT JOIN LeagueRosterEntries r ON r.TeamId = ids.TeamId AND r.LeagueId = ?
        LEFT JOIN GroupNames g ON g.GroupId = r.GroupId AND g.LeagueId = r.LeagueId
        WHERE ids.TeamId > 0 ORDER BY TeamName COLLATE NOCASE`)
        .all(season.ExternalLeagueId, season.ExternalLeagueId, season.ExternalLeagueId, season.ExternalLeagueId);
      for (const t of matched) if (!list.some(row => row.teamId === t.TeamId)) {
        list.push({ key: `t${t.TeamId}`, teamId: t.TeamId, name: t.TeamName, group: t.GroupName || '' });
      }
    }
    return list;
  }

  roster(season, team) {
    if (team.submissionId) {
      let rows = this.db.prepare('SELECT PlayerId, Slot FROM TeamRosterPlayers WHERE TeamSubmissionId = ? ORDER BY Slot').all(team.submissionId);
      if (!rows.length) rows = this.db.prepare('SELECT PlayerId, Slot FROM SeasonTeamPlayers WHERE TeamSubmissionId = ? ORDER BY Slot').all(team.submissionId);
      const order = readRosterOrder(this.db, team.submissionId);
      rows.sort((a, b) => order.indexOf(a.Slot) - order.indexOf(b.Slot));
      if (rows.length) return { source: 'signup', players: this.names(rows.map(p => p.PlayerId)) };
    }
    if (!team.teamId || !season.ExternalLeagueId) return { source: 'unknown', players: [] };
    const confirmed = this.db.prepare(`SELECT PlayerId FROM ChampionshipRosterPlayers
      WHERE SeasonId = ? AND TeamId = ? ORDER BY Slot`).all(season.SeasonId, team.teamId);
    const rows = this.db.prepare(`SELECT p.PlayerId, COUNT(DISTINCT p.MatchId) Games
      FROM MatchLeague ml JOIN MatchTeamPlayer p ON p.MatchId = ml.MatchId
      JOIN MatchTeam m ON m.MatchId = ml.MatchId
      WHERE ml.LeagueId = ? AND p.TeamId = ? AND p.TeamId IN (m.TeamRad, m.TeamDire) AND p.PlayerId > 0
      GROUP BY p.PlayerId ORDER BY Games DESC, p.PlayerId`).all(season.ExternalLeagueId, team.teamId);
    const order = [...confirmed.map(p => p.PlayerId), ...rows.map(p => p.PlayerId)];
    return { source: confirmed.length ? 'championship' : 'observed', players: this.names([...new Set(order)])
      .map(p => ({ ...p, games: rows.find(r => r.PlayerId === p.id)?.Games || 0 })) };
  }

  names(ids) {
    const get = this.db.prepare('SELECT CAST(PlayerName AS TEXT) name FROM PlayerInfo WHERE PlayerId = ?');
    return ids.map(id => ({ id, name: get.get(id)?.name || `Player ${id}` }));
  }

  setup(seasonId) {
    const seasons = this.db.prepare(`SELECT SeasonId id, LeagueName name, Status status, ExternalLeagueId leagueId
      FROM LeagueSeasons ORDER BY (Status <> 'ended') DESC, ExternalLeagueId DESC, SeasonId DESC`).all();
    const id = seasonId || seasons[0]?.id;
    if (!id) return { seasons, teams: [], seasonId: null, heroes: [], format: DEFAULT_FORMAT };
    const season = this.getSeason(id);
    const teams = this.teams(season).map(team => ({ ...team, roster: this.roster(season, team) }));
    const ourTeam = [...teams].filter(t => t.roster.players.some(p => p.id === 49219700))
      .sort((a, b) => Number(b.roster.source === 'signup') - Number(a.roster.source === 'signup')
        || (b.roster.players.find(p => p.id === 49219700)?.games || 0) - (a.roster.players.find(p => p.id === 49219700)?.games || 0))[0]?.key || teams[0]?.key || '';
    return { seasons, seasonId: id, teams, ourTeam, opponentTeam: teams.find(t => t.key !== ourTeam)?.key || '',
      heroes: this.db.prepare('SELECT HeroId id, HeroName name FROM HeroInfo ORDER BY HeroName').all(), format: DEFAULT_FORMAT };
  }

  searchPlayers(query) {
    const search = String(query || '').trim().slice(0, 60);
    if (search.length < 2) return [];
    const escaped = search.replace(/[\\%_]/g, '\\$&');
    return this.db.prepare(`SELECT PlayerId id, CAST(PlayerName AS TEXT) name FROM PlayerInfo
      WHERE PlayerId > 0 AND (CAST(PlayerId AS TEXT) LIKE ? ESCAPE '\\' OR PlayerName LIKE ? ESCAPE '\\')
      ORDER BY PlayerName COLLATE NOCASE LIMIT 30`).all(`%${escaped}%`, `%${escaped}%`);
  }

  history(season, asOf, mode = 'adaptive') {
    const leagueId = season.ExternalLeagueId || this.db.prepare('SELECT MAX(LeagueId) id FROM LeagueInfo').get().id || 0;
    return this.scouting.read(leagueId, new Date(asOf).toISOString(), mode,
      { getMeta: cutoff => readDraftMeta(this.db, cutoff) }).history;
  }

  context(config) {
    try { validateDraftState({ version: 1, config, board: [] }); } catch (e) { fail(e.message); }
    config={...config,asOf:new Date(config.asOf).toISOString()};
    if (Date.parse(config.asOf) > this.now() + 60000) fail('The data cutoff cannot be in the future.');
    const season = this.getSeason(config.seasonId), teams = this.teams(season);
    const our = teams.find(t => t.key === config.ourTeam), opponent = teams.find(t => t.key === config.opponentTeam);
    if (!our || !opponent) fail('Choose teams from this season.');
    const ids = [...config.lineups.our, ...config.lineups.opponent].map(p => p.id);
    const known = this.names(ids);
    for (const id of ids) if (!this.db.prepare('SELECT 1 FROM PlayerInfo WHERE PlayerId = ?').get(id)) fail(`Player ${id} is not in PlayerInfo.`);
    const leagueId = season.ExternalLeagueId || this.db.prepare('SELECT MAX(LeagueId) id FROM LeagueInfo').get().id || 0;
    const prepared = this.scouting.read(leagueId, config.asOf, config.metaMode || 'adaptive',
      { playerIds: ids, getMeta: cutoff => readDraftMeta(this.db, cutoff) });
    config = { ...config, asOf: prepared.asOf };
    const history = prepared.history, players = {}, seasonComfort = new Map();
    const selectedPlayers = new Set(ids);
    // League-wide picks and bans since the patch (or recent), and each selected player's games since it.
    const league = buildLeagueWindow(history, config.asOf);
    const patchStart = league.patchStartsAt ? Date.parse(league.patchStartsAt) : null, sincePatch = new Map();
    if (patchStart !== null) for (const match of history.raw) {
      const at = Date.parse(match.kickoff || match.date);
      if (at < patchStart || at >= Date.parse(config.asOf)) continue;
      for (const player of match.players) if (selectedPlayers.has(player.PlayerId)) {
        const heroes = sincePatch.get(player.PlayerId) || {};
        heroes[player.HeroId] = (heroes[player.HeroId] || 0) + 1;
        sincePatch.set(player.PlayerId, heroes);
      }
    }
    for (const match of history.raw) {
      if (!season.ExternalLeagueId || match.leagueId !== season.ExternalLeagueId) continue;
      for (const player of match.players) {
        if (!selectedPlayers.has(player.PlayerId)) continue;
        if (!seasonComfort.has(player.PlayerId)) seasonComfort.set(player.PlayerId, { games: 0, wins: 0, heroes: new Map() });
        const row = seasonComfort.get(player.PlayerId), won = Number(player.TeamId === match.winner);
        row.games++; row.wins += won;
        if (!row.heroes.has(player.HeroId)) row.heroes.set(player.HeroId, { id: player.HeroId, games: 0, wins: 0 });
        const hero = row.heroes.get(player.HeroId); hero.games++; hero.wins += won;
      }
    }
    // Every league game each selected player has on a hero, for awareness. Unlike the model's history
    // this keeps older seasons without a DatePlayed, dated by the match start time instead.
    // Optional: skipped when the source match tables are unavailable, like the rest of the context.
    const careerHeroes = new Map(), sources = ['MatchLeague', 'MatchTeam', 'MatchPlayer', 'MatchTeamPlayer'];
    const haveSources = this.db.prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN (${sources.map(() => '?').join(',')})`).get(...sources).n === sources.length;
    if (haveSources) for (const r of this.db.prepare(`WITH memberships AS (
        SELECT MatchId,PlayerId,MIN(TeamId) TeamId FROM MatchTeamPlayer WHERE PlayerId IN (SELECT value FROM json_each(@ids))
        GROUP BY MatchId,PlayerId HAVING COUNT(DISTINCT TeamId)=1),
      games AS (SELECT mp.PlayerId,MIN(mp.HeroId) HeroId,MAX(t.TeamId=m.WinnerId) won,
        COALESCE(datetime(ml.DatePlayed),datetime(m.StartTimeUtc,'unixepoch')) playedAt
        FROM MatchLeague ml JOIN MatchTeam m ON m.MatchId=ml.MatchId JOIN MatchPlayer mp ON mp.MatchId=m.MatchId
        JOIN memberships t ON t.MatchId=mp.MatchId AND t.PlayerId=mp.PlayerId
        WHERE ml.LeagueId<=@league AND m.WinnerId IN (m.TeamRad,m.TeamDire) AND m.TeamRad<>m.TeamDire AND COALESCE(m.Rehost,0)=0
          AND t.TeamId IN (m.TeamRad,m.TeamDire)
        GROUP BY mp.MatchId,mp.PlayerId HAVING COUNT(DISTINCT mp.HeroId)=1)
      SELECT PlayerId playerId,HeroId id,COUNT(*) games,SUM(won) wins,MAX(playedAt) lastPlayedAt FROM games
      WHERE playedAt<datetime(@asOf) GROUP BY PlayerId,HeroId ORDER BY games DESC,wins DESC,HeroId`)
      .all({ ids: JSON.stringify(ids), league: leagueId, asOf: config.asOf })) {
      if (!careerHeroes.has(r.playerId)) careerHeroes.set(r.playerId, []);
      careerHeroes.get(r.playerId).push({ id: r.id, games: r.games, wins: r.wins, lastPlayedAt: r.lastPlayedAt ? `${r.lastPlayedAt.replace(' ', 'T')}Z` : null });
    }
    for (const player of known) {
      const row = history.players[player.id];
      players[player.id] = { ...player, games: row?.games || 0, wins: row?.wins || 0, effectiveGames: row?.effectiveGames || 0,
        effectiveWins: row?.effectiveWins || 0, practiceGames:row?.practiceGames || 0,
        currentGames: row?.currentGames || 0, lastPlayedAt: row?.lastPlayedAt || null,
        heroes: Object.values(row?.heroes || {}).sort((a, b) => b.games - a.games), ...prepared.public.players[player.id],
        sincePatchHeroes: sincePatch.get(player.id) || {}, careerHeroes: careerHeroes.get(player.id) || [],
        seasonComfort: { games: seasonComfort.get(player.id)?.games || 0, wins: seasonComfort.get(player.id)?.wins || 0,
          heroes: [...(seasonComfort.get(player.id)?.heroes.values() || [])].sort((a, b) => b.games - a.games || b.wins - a.wins || a.id - b.id) } };
    }
    const heroProfiles = Object.fromEntries(this.db.prepare('SELECT * FROM DraftGodHeroProfiles WHERE UpdatedAt <= ?').all(config.asOf)
      .filter(r => patchAt(history.meta.patches,r.UpdatedAt)?.key===history.meta.current?.key)
      .map(r => [r.HeroId, { roles: JSON.parse(r.RolesJson), tags: JSON.parse(r.TagsJson), updatedAt: r.UpdatedAt }]));
    if (history.meta.current) for (const r of this.db.prepare('SELECT * FROM DraftGodHeroProfileVersions WHERE PatchKey=?').all(history.meta.current.key)) {
      heroProfiles[r.HeroId]={roles:JSON.parse(r.RolesJson),tags:JSON.parse(r.TagsJson),updatedAt:r.UpdatedAt,patch:r.PatchKey};
    }
    const historicalNames = new Map();
    const historicalName = (league, team) => {
      const key = `${league}:${team}`;
      if (!historicalNames.has(key)) historicalNames.set(key, this.db.prepare(`SELECT
        COALESCE(n.DisplayName,r.DisplayName,t.TeamName,'Team ' || ids.TeamId) name FROM (SELECT ? TeamId) ids
        LEFT JOIN TeamInfo t ON t.TeamId=ids.TeamId
        LEFT JOIN LeagueTeamNames n ON n.TeamId=ids.TeamId AND n.LeagueId=?
        LEFT JOIN LeagueRosterEntries r ON r.TeamId=ids.TeamId AND r.LeagueId=?`).get(team, league, league).name);
      return historicalNames.get(key);
    };
    const teamHistory = recentLeagueHistory(history, season.ExternalLeagueId);
    const intelligence=buildDraftIntelligence(history,config,{our:our.teamId,opponent:opponent.teamId},history.meta);
    const context = { meta: { ...history.meta, stale:!history.meta.checkedAt || this.now()-Date.parse(history.meta.checkedAt)>7*86400000,
      patches:history.meta.patches.map(({heroes,...p})=>({...p,changedHeroes:Object.keys(heroes).length})), mode:config.metaMode || 'adaptive', counts:history.patchCounts }, intelligence,
      modelVersion: MODEL_VERSION, generatedAt: new Date(this.now()).toISOString(), asOf: config.asOf, analytics: prepared.snapshot,
      season: { id: season.SeasonId, name: season.LeagueName, leagueId },
      heroes: this.db.prepare('SELECT HeroId id, HeroName name FROM HeroInfo ORDER BY HeroName').all()
        .map(hero => ({ ...hero, portraitUrl: `https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/heroes/${toHeroSlug(hero.name)}.png` })),
      players, heroProfiles, heroRates: history.heroRates, league, evaluation: prepared.evaluation || null, globalMeta: prepared.globalMeta,
      teamDraftProfiles: Object.fromEntries(['our', 'opponent'].map(side => [side,
        { ...buildTeamDraftProfile(teamHistory, config.lineups[side].map(p => p.id), history.meta, config.metaMode || 'adaptive'),
          positionPhases: buildDraftPositionPhases(teamHistory, config.lineups[side]),
          banScouting: buildBanScouting({ history: teamHistory, banning: config.lineups[side], against: config.lineups[side === 'our' ? 'opponent' : 'our'],
            players, asOf: config.asOf, league }),
          previousDrafts: this.withSeries(buildRosterDraftHistory(teamHistory, config.lineups[side].map(p => p.id)).map(row => ({ ...row,
            previousSeason: row.leagueId !== teamHistory.currentLeague,
            selectedTeamName: historicalName(row.leagueId, row.selectedTeamId),
            opponentTeamName: historicalName(row.leagueId, row.opponentTeamId) }))) }])),
      matchups: Object.fromEntries(Object.entries(history.matchups).filter(([,r])=>r.effectiveGames>=5)),
      teams: { [our.key]: { ...(history.teams[our.teamId] || { games: 0, heroes: {}, pairs: {}, bans: {} }), name: our.name, teamId: our.teamId },
        [opponent.key]: { ...(history.teams[opponent.teamId] || { games: 0, heroes: {}, pairs: {}, bans: {} }), name: opponent.name, teamId: opponent.teamId } },
      coverage: { matches: history.matches, leagues: history.leagues, excludedUndated: history.excludedUndated,
        public: prepared.public.coverage, rosterConfirmed: true } };
    context.evidence = { version: DRAFT_EVIDENCE_VERSION,
      teams: { our: rosterEvidence(context, config, 'our'), opponent: rosterEvidence(context, config, 'opponent') } };
    return context;
  }

  // Which league series each previous draft belongs to.
  withSeries(drafts) {
    if (!drafts.length) return drafts;
    const curated = new Map(this.db.prepare(`SELECT sm.MatchId matchId,MIN(sm.SeriesId) seriesId,s.Stage stage FROM SeriesMatch sm
      LEFT JOIN SeriesInfo s ON s.SeriesId=sm.SeriesId WHERE sm.MatchId IN (SELECT value FROM json_each(?)) GROUP BY sm.MatchId`)
      .all(JSON.stringify(drafts.map(d => d.matchId))).map(row => [row.matchId, row]));
    return attachSeries(drafts, curated);
  }
  listDrafts(actor = DRAFT_GOD_OWNER_ID, workspaceId = undefined) {
    if (workspaceId !== undefined) this.workspaces.access(workspaceId, actor);
    const owner = actor === DRAFT_GOD_OWNER_ID, visible = JSON.stringify(this.workspaces.list(actor).map(w => w.id));
    return this.db.prepare(`SELECT d.DraftId id,d.Name name,d.Revision revision,d.UpdatedAt updatedAt,d.WorkspaceId workspaceId
      FROM DraftGodDrafts d WHERE (? OR d.WorkspaceId IN (SELECT value FROM json_each(?)))
      AND (?=0 OR COALESCE(d.WorkspaceId,0)=?) ORDER BY d.UpdatedAt DESC LIMIT 50`)
      .all(owner ? 1 : 0, visible, workspaceId === undefined ? 0 : 1, workspaceId || 0)
      .map(row => ({ ...row, canEdit: true }));
  }
  getDraft(id, actor = DRAFT_GOD_OWNER_ID) {
    const row = this.db.prepare('SELECT * FROM DraftGodDrafts WHERE DraftId = ?').get(id);
    if (!row) fail('Draft not found', 404);
    const access = this.workspaces.access(row.WorkspaceId, actor);
    return { id: row.DraftId, workspaceId: row.WorkspaceId, canEdit: access.canEdit,
      name: row.Name, revision: row.Revision, state: JSON.parse(row.StateJson), updatedAt: row.UpdatedAt };
  }
  saveDraft(id, input, actor = DRAFT_GOD_OWNER_ID) {
    const existing = id ? this.getDraft(id, actor) : null;
    const workspaceId = existing ? existing.workspaceId : input?.workspaceId || null;
    if (existing && input?.workspaceId !== undefined && input.workspaceId !== workspaceId) fail('A plan cannot change workspace.', 400);
    this.workspaces.match(workspaceId, actor, input?.state?.config || {});
    const name = String(input?.name || '').trim();
    if (!name || name.length > 100) fail('Give this draft a name of up to 100 characters.');
    try { validateDraftState(input?.state); } catch (e) { fail(e.message); }
    if (!id && workspaceId && input.inheritPools === true) {
      const previous = this.db.prepare('SELECT StateJson FROM DraftGodDrafts WHERE WorkspaceId=? ORDER BY UpdatedAt DESC,DraftId DESC LIMIT 1').get(workspaceId);
      const pools = previous ? JSON.parse(previous.StateJson).plan?.pools || {} : {};
      const own = new Set(input.state.config.lineups.our.map(p => String(p.id)));
      const plan = input.state.plan || emptyDraftPlan();
      input = { ...input, state: { ...input.state, plan: { ...plan, pools: { ...Object.fromEntries(Object.entries(pools).filter(([id]) => own.has(id))), ...plan.pools } } } };
      try { validateDraftState(input.state); } catch (e) { fail(e.message); }
    }
    const state = JSON.stringify(input.state);
    if (Buffer.byteLength(state) > 65536) fail('Saved draft is too large.');
    const heroes = new Set(this.db.prepare('SELECT HeroId FROM HeroInfo').all().map(h => h.HeroId));
    if ([input.state.board, ...(input.state.undo || []), ...(input.state.redo || [])].some(board => board.some(p => !heroes.has(p.heroId)))) fail('Unknown hero in draft.');
    if (input.state.plan && [...input.state.plan.targets.map(r => r.heroId), ...Object.values(input.state.plan.pools).flatMap(p => [...p.include, ...p.exclude])]
      .some(hero => !heroes.has(hero))) fail('Unknown hero in plan.');
    // Resolve team and player references without rebuilding the analytical context.
    const teams = this.teams(this.getSeason(input.state.config.seasonId));
    if (![input.state.config.ourTeam, input.state.config.opponentTeam].every(key => teams.some(t => t.key === key))) fail('Unknown season team.');
    for (const p of [...input.state.config.lineups.our, ...input.state.config.lineups.opponent]) {
      if (!this.db.prepare('SELECT 1 FROM PlayerInfo WHERE PlayerId = ?').get(p.id)) fail('Unknown lineup player.');
    }
    const now = new Date(this.now()).toISOString();
    if (!id) {
      const result = this.db.prepare('INSERT INTO DraftGodDrafts (Name,StateJson,CreatedAt,UpdatedAt,WorkspaceId) VALUES (?,?,?,?,?)').run(name, state, now, now, workspaceId);
      return this.getDraft(Number(result.lastInsertRowid), actor);
    }
    if (!Number.isSafeInteger(input.revision)) fail('Reload the saved draft before editing.', 409);
    if (!this.db.prepare('UPDATE DraftGodDrafts SET Name=?,StateJson=?,Revision=Revision+1,UpdatedAt=? WHERE DraftId=? AND Revision=?')
      .run(name, state, now, id, input.revision).changes) fail('This draft changed in another tab. Reopen it or save a new scenario.', 409);
    return this.getDraft(id, actor);
  }
  // Live co-editing: apply someone's changes on top of the current version (see shared/draftSync.js).
  // Synchronous read-modify-write, so concurrent requests apply one after another.
  applyDraftChanges(id, ops, actor = DRAFT_GOD_OWNER_ID) {
    const current = this.getDraft(id, actor);
    const next = applyDraftOps(current, ops);
    return this.saveDraft(id, { name: next.name, state: next.state, revision: current.revision }, actor);
  }
  deleteDraft(id, actor = DRAFT_GOD_OWNER_ID) {
    this.getDraft(id, actor);
    if (!this.db.prepare('DELETE FROM DraftGodDrafts WHERE DraftId=?').run(id).changes) fail('Draft not found', 404);
  }
  saveHeroProfile(id, input) {
    if (!this.db.prepare('SELECT 1 FROM HeroInfo WHERE HeroId=?').get(id)) fail('Hero not found', 404);
    const roles = input?.roles, tags = input?.tags;
    if (!Array.isArray(roles) || !Array.isArray(tags) || roles.length > 5 || tags.length > TRAITS.length
      || roles.some(r => !Number.isInteger(r) || r < 1 || r > 5) || tags.some(t => !TRAITS.includes(t))
      || new Set(roles).size !== roles.length || new Set(tags).size !== tags.length) fail('Choose valid positions and composition traits.');
    if(input.patch) {
      if(typeof input.patch!=='string' || input.patch.length>20) fail('Choose a valid patch.');
      if(!this.db.prepare('SELECT 1 FROM DraftGodPatches WHERE PatchKey=?').get(input.patch)) fail('Unknown patch.');
      this.db.prepare('INSERT INTO DraftGodHeroProfileVersions VALUES (?,?,?,?,?) ON CONFLICT(HeroId,PatchKey) DO UPDATE SET RolesJson=excluded.RolesJson,TagsJson=excluded.TagsJson,UpdatedAt=excluded.UpdatedAt')
        .run(id,input.patch,JSON.stringify(roles),JSON.stringify(tags),new Date(this.now()).toISOString());
      return {roles,tags,patch:input.patch};
    }
    this.db.prepare(`INSERT INTO DraftGodHeroProfiles VALUES (?,?,?,?) ON CONFLICT(HeroId) DO UPDATE
      SET RolesJson=excluded.RolesJson,TagsJson=excluded.TagsJson,UpdatedAt=excluded.UpdatedAt`)
      .run(id, JSON.stringify(roles), JSON.stringify(tags), new Date(this.now()).toISOString());
    return { roles, tags };
  }
  saveMetaOverride(patch,input) {
    if(!this.db.prepare('SELECT 1 FROM DraftGodPatches WHERE PatchKey=?').get(patch)) fail('Unknown patch.');
    const heroId=input?.heroId ?? 0, transfer=input?.transfer, note=String(input?.note || '').trim();
    if(!Number.isSafeInteger(heroId)||heroId<0 || (heroId && !this.db.prepare('SELECT 1 FROM HeroInfo WHERE HeroId=?').get(heroId))) fail('Choose a valid hero or all heroes.');
    if(transfer===null){this.db.prepare('DELETE FROM DraftGodMetaOverrides WHERE PatchKey=? AND HeroId=?').run(patch,heroId);return {success:true};}
    if(typeof transfer!=='number'||!Number.isFinite(transfer)||transfer<0||transfer>1||!note||note.length>300) fail('Use a transfer from 0 to 1 and a reason of up to 300 characters.');
    this.db.prepare('INSERT INTO DraftGodMetaOverrides VALUES (?,?,?,?,?) ON CONFLICT(PatchKey,HeroId) DO UPDATE SET Transfer=excluded.Transfer,Note=excluded.Note,UpdatedAt=excluded.UpdatedAt')
      .run(patch,heroId,transfer,note,new Date(this.now()).toISOString());return {success:true};
  }
}
