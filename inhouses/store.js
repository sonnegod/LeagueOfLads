import {ensureInhouseSchema} from './schema.js';
import {selectPlayers, captains, selectVolunteerCaptains, bestTeams, autoPick, draftTurnSide, PICK_ORDER, ratingChanges} from './model.js';
import {randomBytes, randomInt} from 'node:crypto';
import {draftChoices, lobbyChoices} from './lobbyChoices.js';
import {InhouseAccess} from './access.js';
import {inhouseAvailabilityLabels, isInhouseQueueEnabled} from '../shared/inhouseAvailability.js';
import {allInhouseBotsInactive, inhouseBotStatus} from '../shared/inhouseBotStatus.js';

const CAPTAIN_VOLUNTEER_MS = 20_000;
const QUEUE_CHECK_INTERVAL_MS = 30 * 60_000;
const QUEUE_CHECK_GRACE_MS = 2 * 60_000;
const isCaptainSelection = game => game.Status === 'drafting' && game.CaptainA == null && game.CaptainB == null;

export function fail(message, status = 400) {throw Object.assign(new Error(message), {status});}
export function positiveId(value, label = 'ID') {
  if (!/^\d+$/.test(String(value ?? '')) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) fail(`Invalid ${label}`);
  return Number(value);
}
const unpack = row => ({playerId: row.PlayerId, name: row.Name, roles: JSON.parse(row.RolesJson),
  offRole: Boolean(row.OffRole), rating: row.Rating, games: row.Games, wins: row.Wins, losses: row.Losses,
  joinedAt: row.JoinedAt, side: row.Side || null, position: row.Position || null,
  ready: Boolean(row.Ready), pickNumber: row.PickNumber, ratingBefore: row.RatingBefore,
  ratingAfter: row.RatingAfter, ratingDelta: row.RatingDelta});
const privateProfile = row => ({...unpack(row), preferencesPromptedAt: row.PreferencesPromptedAt});
const reasonText = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) fail('Enter a reason (up to 500 characters)');
  return value.trim();
};

export class InhouseStore {
  constructor(db, {clock = Date.now, random = randomInt} = {}) {
    this.db = db;
    this.clock = clock;
    this.random = random;
    this.listeners = new Set();
    ensureInhouseSchema(db);
    this.access = new InhouseAccess(this);
  }
  mutate(fn) {
    let changed = false;
    const result = this.db.transaction(() => {
      const before = this.db.prepare('SELECT total_changes() n').get().n;
      const result = fn();
      changed = this.db.prepare('SELECT total_changes() n').get().n !== before;
      if (changed) this.db.prepare('UPDATE InhouseMeta SET Revision=Revision+1 WHERE Id=1').run();
      return result;
    }).immediate();
    if (changed && !this.db.inTransaction) this.notify();
    return result;
  }
  subscribe(listener) {this.listeners.add(listener); return () => this.listeners.delete(listener);}
  notify() {
    for (const listener of this.listeners) {
      try {listener();} catch {console.error('Inhouse live update could not be delivered');}
    }
  }
  revision() {return this.db.prepare('SELECT Revision FROM InhouseMeta WHERE Id=1').get().Revision;}
  settings() {
    const s = this.db.prepare('SELECT * FROM InhouseSettings WHERE Id=1').get();
    return {leagueId: s.LeagueId, queueMode: s.QueueMode, draftMode: s.DraftMode, launchMinutes: s.LaunchMinutes, version: s.Version,
      gameMode: s.GameMode, serverRegion: s.ServerRegion, availability:s.Availability};
  }
  setAvailability(body, actorId) {
    return this.mutate(()=>{
      const current=this.settings();
      if(body.version!==current.version)fail('Settings changed. Refresh before saving.',409);
      if (typeof body.availability !== 'string' || !Object.hasOwn(inhouseAvailabilityLabels, body.availability))
        fail('Choose a valid inhouse availability mode');
      if(body.availability===current.availability)return {settings:current};
      this.db.prepare('UPDATE InhouseSettings SET Availability=?,Version=Version+1 WHERE Id=1').run(body.availability);
      const removed=body.availability==='open'?0:this.db.prepare('DELETE FROM InhouseQueue WHERE InhouseId IS NULL').run().changes;
      this.audit('availability',actorId,null,{from:current.availability,to:body.availability,waitingReleased:removed});
      this.advance(this.clock());
      return {settings:this.settings()};
    });
  }
  participation(playerId) {
    if(!playerId)return {activeGameId:null,hasHistory:false};
    const row=this.db.prepare(`SELECT MAX(CASE WHEN g.Status NOT IN ('completed','cancelled') THEN g.InhouseId END) activeGameId,
      COUNT(*) n FROM InhouseMembers m JOIN InhouseGames g USING(InhouseId) WHERE m.PlayerId=?`).get(playerId);
    return {activeGameId:row.activeGameId||null,hasHistory:row.n>0};
  }
  audit(action, actorId, inhouseId, details) {
    const saved = {...details};
    if (actorId) saved.actorName = this.access.playerName(actorId);
    if (/^(vouch|community-manager)-(added|removed)$/.test(action))
      saved.playerName = this.access.playerName(details.playerId);
    this.db.prepare('INSERT INTO InhouseAudit(At,ActorId,InhouseId,Action,DetailsJson) VALUES(?,?,?,?,?)')
      .run(this.clock(), actorId || null, inhouseId || null, action, JSON.stringify(saved));
  }
  saveSettings(body) {
    return this.mutate(() => {
      const current = this.settings();
      if (body.version !== current.version) fail('Settings changed. Refresh before saving.', 409);
      const leagueId = positiveId(body.leagueId, 'inhouse ticket ID');
      if (leagueId > 4294967295) fail('Invalid inhouse ticket ID');
      if (!['fifo', 'preference'].includes(body.queueMode) || !['captain', 'automatic'].includes(body.draftMode)) fail('Choose a valid queue and draft mode');
      const minutes = positiveId(body.launchMinutes, 'launch window');
      if (minutes > 120) fail('Launch window must be between 1 and 120 minutes');
      const gameMode = body.gameMode ?? current.gameMode,
        serverRegion = body.serverRegion ?? current.serverRegion;
      if (![1,2].includes(gameMode) || ![1,2,3,5,7,8,9,10,11,14,15,16,19].includes(serverRegion)) fail('Choose valid game mode and server region settings');
      this.db.prepare('UPDATE InhouseSettings SET LeagueId=?,QueueMode=?,DraftMode=?,LaunchMinutes=?,GameMode=?,ServerRegion=?,Version=Version+1 WHERE Id=1')
        .run(leagueId, body.queueMode, body.draftMode, minutes, gameMode, serverRegion);
      this.advance(this.clock());
      return this.settings();
    });
  }
  ensurePlayer(playerId, name) {
    const id = positiveId(playerId, 'player');
    const saved = String(name || `Player ${id}`).slice(0, 100);
    this.db.prepare("INSERT OR IGNORE INTO InhousePlayers(PlayerId,Name,RolesJson) VALUES(?,?,'[]')").run(id, saved);
    this.db.prepare('UPDATE InhousePlayers SET Name=? WHERE PlayerId=? AND Name<>?').run(saved, id, saved);
    return id;
  }
  profile(playerId, name) {
    return this.mutate(() => {
      const id = this.ensurePlayer(playerId, name);
      return privateProfile(this.db.prepare('SELECT * FROM InhousePlayers WHERE PlayerId=?').get(id));
    });
  }
  setPreferences(playerId, body, name) {
    const id = this.ensurePlayer(playerId, name);
    if (!Array.isArray(body.roles) || body.roles.length > 5 || (!body.roles.length && body.offRole !== true) ||
      body.roles.some(role => !Number.isInteger(role) || role < 1 || role > 5) || new Set(body.roles).size !== body.roles.length ||
      typeof body.offRole !== 'boolean') fail('Rank at least one position and choose whether to accept other positions');
    if (this.db.prepare('SELECT 1 FROM InhouseQueue WHERE PlayerId=? AND InhouseId IS NOT NULL').get(id)) fail('Preferences are locked while you are in an inhouse', 409);
    this.db.prepare('UPDATE InhousePlayers SET RolesJson=?,OffRole=?,PreferencesPromptedAt=COALESCE(PreferencesPromptedAt,?) WHERE PlayerId=?')
      .run(JSON.stringify(body.roles), Number(body.offRole), this.clock(), id);
    return id;
  }
  preferences(playerId, body, name) {
    return this.mutate(() => {
      this.setPreferences(playerId, body, name);
      this.advance(this.clock());
      return privateProfile(this.db.prepare('SELECT * FROM InhousePlayers WHERE PlayerId=?').get(playerId));
    });
  }
  dismissPreferencesPrompt(playerId, name) {
    return this.mutate(() => {
      const id = this.ensurePlayer(playerId, name);
      this.db.prepare('UPDATE InhousePlayers SET PreferencesPromptedAt=? WHERE PlayerId=? AND PreferencesPromptedAt IS NULL').run(this.clock(), id);
      return privateProfile(this.db.prepare('SELECT * FROM InhousePlayers WHERE PlayerId=?').get(id));
    });
  }
  join(playerId, body, name) {
    return this.mutate(() => {
      const settings = this.settings();
      if (!isInhouseQueueEnabled(settings.availability)) fail('The inhouse queue is closed.', 409);
      if (!settings.leagueId) fail('An admin must configure the inhouse ticket before queueing opens', 409);
      const id = positiveId(playerId, 'player');
      if (!this.access.permissions(id).canQueue) fail('A community manager must vouch for you before you can queue', 403);
      if (this.db.prepare('SELECT 1 FROM InhouseQueue WHERE PlayerId=?').get(id)) fail('You are already queued or reserved for an inhouse', 409);
      this.setPreferences(id, body, name);
      const now = this.clock();
      this.db.prepare('INSERT INTO InhouseQueue(PlayerId,JoinedAt,NextCheckAt) VALUES(?,?,?)')
        .run(id, now, now + QUEUE_CHECK_INTERVAL_MS);
      this.advance(now);
      return {ok: true};
    });
  }
  confirmQueueCheck(playerId, deadline) {
    const expectedDeadline = positiveId(deadline, 'queue check deadline');
    return this.mutate(() => {
      const now = this.clock();
      const confirmed = this.db.prepare(`UPDATE InhouseQueue SET NextCheckAt=?,QueueCheckDeadline=NULL
        WHERE PlayerId=? AND InhouseId IS NULL AND QueueCheckDeadline=? AND QueueCheckDeadline>?`)
        .run(now + QUEUE_CHECK_INTERVAL_MS, playerId, expectedDeadline, now);
      if (!confirmed.changes) fail('This queue check has ended.', 409);
      return {ok: true};
    });
  }
  maintainQueueChecks(now) {
    const expired = this.db.prepare(`DELETE FROM InhouseQueue
      WHERE InhouseId IS NULL AND QueueCheckDeadline<=? RETURNING PlayerId`).all(now);
    if (expired.length) this.audit('queue-check-expired', null, null, {playerIds: expired.map(row => row.PlayerId)});

    // Existing entries start with a full check interval. Worker downtime does
    // not eat into the response window for a check that has yet to appear.
    this.db.prepare('UPDATE InhouseQueue SET NextCheckAt=? WHERE InhouseId IS NULL AND NextCheckAt IS NULL')
      .run(now + QUEUE_CHECK_INTERVAL_MS);
    this.db.prepare(`UPDATE InhouseQueue SET QueueCheckDeadline=?
      WHERE InhouseId IS NULL AND NextCheckAt<=? AND QueueCheckDeadline IS NULL`)
      .run(now + QUEUE_CHECK_GRACE_MS, now);
  }
  leave(playerId) {
    return this.mutate(() => {
      const q = this.db.prepare('SELECT * FROM InhouseQueue WHERE PlayerId=?').get(playerId);
      if (q?.InhouseId) fail('Your place is reserved. Wait for completion or admin cancellation.', 409);
      this.db.prepare('DELETE FROM InhouseQueue WHERE PlayerId=? AND InhouseId IS NULL').run(playerId);
      return {ok: true};
    });
  }
  leaveOnLogout(playerId) {
    // Logout must not release an existing game reservation or race selection.
    // The conditional delete runs under the same write lock used to select ten.
    return this.mutate(() => ({removed: this.db.prepare('DELETE FROM InhouseQueue WHERE PlayerId=? AND InhouseId IS NULL').run(playerId).changes === 1}));
  }
  clearQueue(actorId) {
    return this.mutate(() => {
      const removed = this.db.prepare('DELETE FROM InhouseQueue WHERE InhouseId IS NULL').run().changes;
      if (removed) this.audit('queue-cleared', actorId, null, {removed});
      return {removed};
    });
  }
  queueSummary() {
    const players = this.db.prepare(`SELECT p.PlayerId playerId,p.Name name FROM InhouseQueue q
      JOIN InhousePlayers p USING(PlayerId) WHERE q.InhouseId IS NULL ORDER BY q.JoinedAt,q.PlayerId`).all();
    return {count: players.length, players};
  }
  playerActivity(playerId) {
    const row = this.db.prepare(`SELECT q.InhouseId,q.QueueCheckDeadline,g.Status,g.Deadline,m.Ready FROM InhouseQueue q
      LEFT JOIN InhouseGames g USING(InhouseId)
      LEFT JOIN InhouseMembers m ON m.InhouseId=q.InhouseId AND m.PlayerId=q.PlayerId
      WHERE q.PlayerId=?`).get(playerId ?? null);
    const now = this.clock(), queued = Boolean(row && !row.InhouseId);
    return {queued, activeGameId:row?.InhouseId||null,
      readyCheck: row?.Status === 'ready' && row.Ready === 0 && row.Deadline > now
        ? {gameId: row.InhouseId, deadline: row.Deadline} : null,
      ...(queued && row.QueueCheckDeadline > now ? {queueCheck: {deadline: row.QueueCheckDeadline}} : {})};
  }
  activitySummary() {
    return this.db.transaction(() => {
      const queue = this.queueSummary();
      const games = this.db.prepare(`SELECT g.InhouseId id,g.Status status,COUNT(m.PlayerId) playerCount
        FROM InhouseGames g JOIN InhouseMembers m USING(InhouseId)
        WHERE g.Status IN ('ready','drafting','awaiting_game','playing')
        GROUP BY g.InhouseId ORDER BY g.InhouseId DESC`).all();
      const activePlayers = games.reduce((sum, game) => sum + game.playerCount, 0);
      return {...queue, games, activePlayers, totalPlayers: queue.count + activePlayers,availability:this.settings().availability};
    })();
  }
  chatAccess(id, playerId) {
    const game = this.rawGame(id);
    if (!this.db.prepare('SELECT 1 FROM InhouseMembers WHERE InhouseId=? AND PlayerId=?').get(game.InhouseId, playerId)) fail('Only players in this inhouse can use its chat', 403);
    return game;
  }
  chatMessages(id, after = null) {
    const columns = 'MessageId id,InhouseId inhouseId,PlayerId playerId,PlayerName name,Body text,SentAt sentAt,ClientId clientId';
    return after == null
      ? this.db.prepare(`SELECT ${columns} FROM InhouseChat WHERE InhouseId=? ORDER BY MessageId DESC LIMIT 100`).all(id).reverse()
      : this.db.prepare(`SELECT ${columns} FROM InhouseChat WHERE InhouseId=? AND MessageId>? ORDER BY MessageId LIMIT 100`).all(id, after);
  }
  readChat(id, playerId) {
    return this.db.transaction(() => {
      const game = this.chatAccess(id, playerId);
      return {inhouseId: game.InhouseId, status: game.Status, messages: this.chatMessages(game.InhouseId)};
    })();
  }
  postChat(id, playerId, body) {
    let inserted = false;
    const result = this.db.transaction(() => {
      const game = this.chatAccess(id, playerId);
      const text = typeof body.text === 'string' ? body.text.replace(/\r\n?/g, '\n').trim() : '';
      if (!text || text.length > 500) fail('Messages must contain 1–500 characters');
      if (typeof body.clientId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(body.clientId)) fail('Invalid message identifier');
      const previous = this.db.prepare('SELECT MessageId FROM InhouseChat WHERE InhouseId=? AND PlayerId=? AND ClientId=?').get(game.InhouseId, playerId, body.clientId);
      if (previous) {
        const existing = this.chatMessages(game.InhouseId, previous.MessageId - 1)[0];
        if (existing.text !== text) fail('This message identifier has already been used', 409);
        return {inhouseId: game.InhouseId, status: game.Status, messages: [existing]};
      }
      if (['completed', 'cancelled'].includes(game.Status)) fail('This lobby has closed', 409);
      const now = this.clock();
      const recent = this.db.prepare('SELECT COUNT(*) n FROM InhouseChat WHERE InhouseId=? AND PlayerId=? AND SentAt>?').get(game.InhouseId, playerId, now - 10000).n;
      if (recent >= 5) fail('Please wait a moment before sending more messages', 429);
      const name = this.db.prepare('SELECT Name FROM InhousePlayers WHERE PlayerId=?').get(playerId).Name;
      const messageId = Number(this.db.prepare('INSERT INTO InhouseChat(InhouseId,PlayerId,PlayerName,Body,SentAt,ClientId) VALUES(?,?,?,?,?,?)')
        .run(game.InhouseId, playerId, name, text, now, body.clientId).lastInsertRowid);
      inserted = true;
      return {inhouseId: game.InhouseId, status: game.Status, messages: this.chatMessages(game.InhouseId, messageId - 1)};
    }).immediate();
    // Chat has its own cursor. Do not republish the entire game/standings
    // snapshot for every line of conversation.
    if (inserted && !this.db.inTransaction) this.notify();
    return result;
  }
  queue() {
    return this.db.prepare(`SELECT p.*,q.JoinedAt FROM InhouseQueue q JOIN InhousePlayers p USING(PlayerId)
      WHERE q.InhouseId IS NULL ORDER BY q.JoinedAt,q.PlayerId`).all().map(unpack);
  }
  rawGame(id) {
    const game = this.db.prepare('SELECT * FROM InhouseGames WHERE InhouseId=?').get(positiveId(id, 'inhouse'));
    if (!game) fail('Inhouse not found', 404);
    return game;
  }
  members(id) {
    return this.db.prepare(`SELECT m.*,p.Name,m.RatingAtDraft Rating,m.GamesAtDraft Games,p.Wins,p.Losses
      FROM InhouseMembers m JOIN InhousePlayers p USING(PlayerId) WHERE m.InhouseId=? ORDER BY m.JoinedAt,m.PlayerId`).all(id)
      .map(row => ({...unpack(row), captainVolunteer:Boolean(row.CaptainVolunteer)}));
  }
  availableBot() {
    if (this.workerRestartUntil() > this.clock()) return null;
    return this.db.prepare("SELECT * FROM InhouseBots WHERE InhouseId IS NULL AND Status='idle' AND LastSeen>? ORDER BY BotId LIMIT 1")
      .get(this.clock() - 45000);
  }
  botStatus() {
    const now = this.clock();
    return this.db.prepare('SELECT BotId id,SteamId steamId,Status status,LastSeen lastSeen,LastError lastError,InhouseId gameId FROM InhouseBots ORDER BY BotId')
      .all().map(bot => ({...bot, status: inhouseBotStatus(bot, now)}));
  }
  workerRestartUntil() {
    return this.db.prepare('SELECT RestartUntil FROM InhouseWorker WHERE Id=1').get().RestartUntil;
  }
  requestWorkerRestart(actorId) {
    return this.mutate(() => {
      const now = this.clock();
      if (this.workerRestartUntil() > now) fail('A restart was recently requested. Try again in a moment.', 409);
      if (this.db.prepare("SELECT 1 FROM InhouseGames WHERE Status NOT IN ('completed','cancelled') LIMIT 1").get())
        fail('Wait for reserved and active games to finish before restarting the worker.', 409);
      if (!allInhouseBotsInactive(this.botStatus(), now)) fail('All bots must be inactive to restart the worker here.', 409);

      // Close the gap between checking for games and PM2 stopping the worker.
      // Matchmaking resumes automatically even if the restart cannot complete.
      const restartUntil = now + 30_000;
      this.db.prepare('UPDATE InhouseWorker SET RestartUntil=? WHERE Id=1').run(restartUntil);
      this.audit('worker-restart-requested', actorId, null, {});
      return restartUntil;
    });
  }
  updateBot(id, {steamId = null, status, error = null}) {
    return this.mutate(() => {
      const previous = this.db.prepare('SELECT * FROM InhouseBots WHERE BotId=?').get(id);
      if (!previous) fail('Unknown lobby bot');
      if (previous.InhouseId && previous.SteamId && previous.SteamId !== steamId) fail('This bot account still owns an inhouse. Restore its original account before replacing it.', 409);
      if (previous.SteamId !== steamId || previous.Status !== status || previous.LastError !== error || !previous.LastSeen || previous.LastSeen < this.clock() - 10000) {
        this.db.prepare('UPDATE InhouseBots SET SteamId=?,Status=?,LastError=?,LastSeen=? WHERE BotId=?').run(steamId, status, error, this.clock(), id);
      }
    });
  }
  releaseBot(botId, gameId) {
    return this.mutate(() => {
      if (!['completed','cancelled'].includes(this.rawGame(gameId).Status)) fail('This bot is still assigned to an active game', 409);
      this.db.prepare('UPDATE InhouseBots SET InhouseId=NULL WHERE BotId=? AND InhouseId=?').run(botId, gameId);
      this.advance(this.clock());
    });
  }
  requestEmptyLobbyCleanup(id, botId, lobbyId) {
    return this.mutate(() => {
      const g = this.rawGame(id);
      if (!['awaiting_game','playing'].includes(g.Status) || !g.BotLaunchedAt || !g.LaunchRosterJson || g.BotId !== botId || g.LobbyId !== lobbyId)
        fail('This bot cannot release this game session', 409);
      if (g.LobbyCleanupRequestedAt != null) return;
      this.db.prepare('UPDATE InhouseGames SET LobbyCleanupRequestedAt=?,HostingError=? WHERE InhouseId=?')
        .run(this.clock(), 'All players left. The bot is leaving its Dota game session; waiting for confirmation.', id);
      this.audit('empty-lobby-cleanup-requested', null, id, {botId, lobbyId});
    });
  }
  hostingUpdate(id, values) {
    const allowed = ['LobbyId','HostingError','BotLaunchedAt','LaunchRosterJson'];
    const entries = Object.entries(values);
    if (!entries.length || entries.some(([key]) => !allowed.includes(key))) fail('Invalid hosting update');
    return this.mutate(() => {
      const g = this.rawGame(id);
      if (['completed','cancelled'].includes(g.Status)) return;
      if (entries.every(([key, value]) => g[key] === value)) return;
      this.db.prepare(`UPDATE InhouseGames SET ${entries.map(([key]) => `${key}=?`).join(',')} WHERE InhouseId=?`)
        .run(...entries.map(([,value]) => value), id);
    });
  }
  lobbyDetails(id, playerId) {
    const g = this.chatAccess(id, playerId);
    return {gameId: g.InhouseId, name: g.LobbyName, password: g.LobbyPassword, lobbyId: g.LobbyId};
  }
  requestReinvite(id, playerId) {
    return this.mutate(() => {
      const g = this.chatAccess(id, playerId), now = this.clock();
      if (g.Status !== 'awaiting_game' || !g.BotId || !g.LobbyId || g.LobbyJoinStartedAt == null || g.BotLaunchedAt || g.Deadline <= now)
        fail('Invitations are available while the lobby is open and waiting for players.', 409);
      const bot = this.botStatus().find(bot => bot.id === g.BotId);
      if (bot?.gameId !== id || bot.status !== 'busy') fail('The lobby bot is reconnecting. Please try again shortly.', 409);
      const member = this.db.prepare('SELECT ReinviteRequestedAt FROM InhouseMembers WHERE InhouseId=? AND PlayerId=?').get(id, playerId);
      if (member.ReinviteRequestedAt != null && member.ReinviteRequestedAt + 30000 > now)
        fail('Please wait 30 seconds between invitation requests.', 429);
      this.db.prepare('UPDATE InhouseMembers SET ReinviteRequestedAt=? WHERE InhouseId=? AND PlayerId=?').run(now, id, playerId);
      return {pending: true, retryAt: now + 30000};
    });
  }
  pendingReinvites(id) {
    return this.db.prepare(`SELECT PlayerId playerId,ReinviteRequestedAt requestedAt FROM InhouseMembers
      WHERE InhouseId=? AND ReinviteRequestedAt IS NOT NULL
      AND (ReinviteHandledAt IS NULL OR ReinviteRequestedAt>ReinviteHandledAt) ORDER BY ReinviteRequestedAt,PlayerId`).all(id);
  }
  finishReinvite(id, playerId, requestedAt) {
    return this.mutate(() => this.db.prepare(`UPDATE InhouseMembers SET ReinviteHandledAt=?
      WHERE InhouseId=? AND PlayerId=? AND ReinviteRequestedAt=?`).run(requestedAt, id, playerId, requestedAt));
  }
  startLobbyTimer(id, lobbyId) {
    return this.mutate(() => {
      const g = this.rawGame(id);
      if (g.Status !== 'awaiting_game' || g.ChoiceTurn < 2 || !g.BotId || g.LobbyId !== lobbyId || g.BotLaunchedAt) fail('This lobby is not ready to open', 409);
      if (g.LobbyJoinStartedAt != null) return;
      const now = this.clock(), deadline = now + g.LaunchMinutes * 60000;
      this.db.prepare('UPDATE InhouseGames SET LobbyJoinStartedAt=?,Deadline=? WHERE InhouseId=?').run(now, deadline, id);
      this.audit('lobby-opened', null, id, {lobbyId, joinDeadline: deadline});
    });
  }
  botMatchResult(matchId) {
    const row = this.db.prepare('SELECT ResultJson FROM InhouseBotResults WHERE MatchId=?').get(matchId);
    return row ? JSON.parse(row.ResultJson) : null;
  }
  saveBotMatchResult(match) {
    if (!['radiant','dire'].includes(match.winner)) return;
    this.mutate(() => this.db.prepare(`INSERT INTO InhouseBotResults(MatchId,ResultJson,VerifiedAt) VALUES(?,?,?)
      ON CONFLICT(MatchId) DO UPDATE SET ResultJson=excluded.ResultJson,VerifiedAt=excluded.VerifiedAt`)
      .run(match.matchId, JSON.stringify(match), this.clock()));
  }
  requestBotLookup(id, matchId, reason, actorId) {
    return this.mutate(() => {
      const game = this.rawGame(id);
      if (!['awaiting_game','playing','completed'].includes(game.Status)) fail('This inhouse cannot be linked in its current state', 409);
      const pending = this.db.prepare("SELECT * FROM InhouseBotLookups WHERE InhouseId=? AND Status='pending'").get(id);
      if (pending?.MatchId === matchId) return {pending: true};
      if (pending) this.db.prepare("UPDATE InhouseBotLookups SET Status='superseded' WHERE LookupId=?").run(pending.LookupId);
      this.db.prepare('INSERT INTO InhouseBotLookups(InhouseId,MatchId,ActorId,Reason,RequestedAt) VALUES(?,?,?,?,?)')
        .run(id, positiveId(matchId, 'match'), positiveId(actorId, 'admin'), reasonText(reason), this.clock());
      return {pending: true};
    });
  }
  finishBotLookup(lookupId, match) {
    return this.mutate(() => {
      const lookup = this.db.prepare("SELECT * FROM InhouseBotLookups WHERE LookupId=? AND Status='pending'").get(lookupId);
      if (!lookup) return;
      if (match.matchId !== lookup.MatchId || !match.winner) fail('Dota has not confirmed the requested match result yet', 503);
      const result = this.applyMatch(lookup.InhouseId, match, {correction: true, actorId: lookup.ActorId, reason: lookup.Reason});
      if (!result.completed) fail('The requested match does not have a valid completed-game result', 409);
      this.saveBotMatchResult(match);
      this.db.prepare("UPDATE InhouseBotLookups SET Status='completed',LastError=NULL WHERE LookupId=?").run(lookupId);
    });
  }
  game(id) {
    const g = this.rawGame(id), players = this.members(id);
    const captainSelection = isCaptainSelection(g);
    const draftChoice = draftChoices(g);
    const turnSide = g.Status === 'drafting' && !captainSelection && !draftChoice ? draftTurnSide(g.Turn, g.DraftFirstSide) : null;
    const fixed = Object.fromEntries(players.filter(p => p.side).map(p => [p.playerId, p.side]));
    const seeds = {A: g.CaptainA, B: g.CaptainB};
    const allowedPicks = turnSide ? players.filter(p => !p.side &&
      bestTeams(players, g.QueueMode, {...fixed, [p.playerId]: turnSide}, seeds)).map(p => p.playerId) : [];
    return {id: g.InhouseId, status: g.Status, leagueId: g.LeagueId, queueMode: g.QueueMode, draftMode: g.DraftMode, playerCount: g.PlayerCount,
      launchMinutes: g.LaunchMinutes, createdAt: g.CreatedAt, deadline: g.Deadline, formedAt: g.FormedAt, rated: g.PlayerCount !== 1,
      turn: g.Turn, captainA: g.CaptainA, captainB: g.CaptainB, matchId: g.MatchId, radiantSide: g.RadiantSide,
      winner: g.Winner, startedAt: g.StartedAt, completedAt: g.CompletedAt, cancelReason: g.CancelReason,
      botId: g.BotId, lobbyId: g.LobbyId, lobbyName: g.LobbyName, gameMode: g.GameMode, serverRegion: g.ServerRegion,
      lobbyJoinStartedAt: g.LobbyJoinStartedAt, botLaunchedAt: g.BotLaunchedAt, lobbyCleanupRequestedAt: g.LobbyCleanupRequestedAt,
      hostingError: g.HostingError,
      captainSelection, draftChoice, lobbyChoices: lobbyChoices(g),
      verification: this.db.prepare('SELECT MatchId matchId,Status status,LastError error FROM InhouseBotLookups WHERE InhouseId=? ORDER BY LookupId DESC LIMIT 1').get(g.InhouseId) || null,
      turnSide, players, allowedPicks};
  }
  snapshot() {
    return this.db.transaction(() => {
      const ids = this.db.prepare(`SELECT InhouseId FROM InhouseGames WHERE Status NOT IN ('completed','cancelled')
        UNION SELECT InhouseId FROM (SELECT InhouseId FROM InhouseGames WHERE Status IN ('completed','cancelled') ORDER BY InhouseId DESC LIMIT 30)
        ORDER BY InhouseId DESC`).all();
      const worker = this.db.prepare('SELECT LastTick lastTick,LastSuccess lastSuccess,LastError lastError FROM InhouseWorker WHERE Id=1').get();
      return {revision: this.revision(), serverNow: this.clock(), settings: this.settings(), worker, bots: this.botStatus(),
        queue: this.queue(), games: ids.map(g => this.game(g.InhouseId)),
        leaderboard: this.db.prepare('SELECT * FROM InhousePlayers ORDER BY Rating DESC,Games DESC,PlayerId').all().map(unpack)};
    })();
  }
  history(before, playerId=null) {
    return this.db.prepare(`SELECT InhouseId FROM InhouseGames g WHERE InhouseId<? AND (? IS NULL OR
      EXISTS(SELECT 1 FROM InhouseMembers m WHERE m.InhouseId=g.InhouseId AND m.PlayerId=?)) ORDER BY InhouseId DESC LIMIT 20`)
      .all(before || Number.MAX_SAFE_INTEGER,playerId,playerId).map(row => this.game(row.InhouseId));
  }
  startSelection(now) {
    this.access.pruneQueue();
    this.maintainQueueChecks(now);
    const settings = this.settings();
    if (!settings.leagueId || !isInhouseQueueEnabled(settings.availability)) return;
    let queue = this.queue();
    while (queue.length >= 10) {
      if (!this.availableBot()) break;
      const selected = selectPlayers(queue, settings.queueMode);
      if (selected.length !== 10) break;
      this.reservePlayers(selected, settings, now);
      const chosen = new Set(selected.map(p => p.playerId));
      queue = queue.filter(p => !chosen.has(p.playerId));
    }
  }
  reservePlayers(selected, settings, now, actorId = null) {
    const bot = this.availableBot();
    if (!bot) fail('All lobby bots are busy or offline. Players remain queued.', 409);
    const id = Number(this.db.prepare(`INSERT INTO InhouseGames(Status,LeagueId,QueueMode,DraftMode,LaunchMinutes,CreatedAt,Deadline,PlayerCount)
      VALUES('ready',?,?,?,?,?,?,?)`).run(settings.leagueId, settings.queueMode, settings.draftMode, settings.launchMinutes, now, now + 60000, selected.length).lastInsertRowid);
    this.db.prepare('UPDATE InhouseGames SET BotId=?,GameMode=?,ServerRegion=?,LobbyName=?,LobbyPassword=?,QueueAvailability=? WHERE InhouseId=?')
      .run(bot.BotId, settings.gameMode, settings.serverRegion, `Lads Inhouse #${id}`, randomBytes(8).toString('hex'),settings.availability, id);
    if (this.db.prepare('UPDATE InhouseBots SET InhouseId=? WHERE BotId=? AND InhouseId IS NULL').run(id, bot.BotId).changes !== 1) fail('Lobby bot was reserved by another game', 409);
    for (const p of selected) {
      this.db.prepare(`INSERT INTO InhouseMembers(InhouseId,PlayerId,JoinedAt,RolesJson,OffRole,RatingAtDraft,GamesAtDraft)
        VALUES(?,?,?,?,?,?,?)`).run(id, p.playerId, p.joinedAt, JSON.stringify(p.roles), Number(p.offRole), p.rating, p.games);
      const reserved = this.db.prepare('UPDATE InhouseQueue SET InhouseId=? WHERE PlayerId=? AND InhouseId IS NULL').run(id, p.playerId);
      if (reserved.changes !== 1) fail('Queue changed during selection', 409);
    }
    this.audit(selected.length < 10 ? 'test-started' : 'selected', actorId, id, {players: selected.map(p => p.playerId),playerCount:selected.length});
    return id;
  }
  startAdminTest(actorId, {playerCount = 2} = {}) {
    return this.mutate(() => {
      this.access.pruneQueue();
      const now = this.clock();
      this.maintainQueueChecks(now);
      const settings = this.settings();
      if (!isInhouseQueueEnabled(settings.availability)) fail('Reopen admin testing before starting a test.', 409);
      if (!settings.leagueId) fail('Configure the inhouse ticket before starting a test', 409);
      if (![1,2].includes(playerCount)) fail('Choose a one-player or two-player admin test');
      const players = this.queue();
      if (players.length !== playerCount) fail(`Exactly ${playerCount === 1 ? 'one player must' : 'two players must'} be waiting in the queue to start this test`, 409);
      if (playerCount === 1 && players[0].playerId !== Number(actorId)) fail('Join the queue yourself to start a solo admin test', 403);
      return {gameId: this.reservePlayers(players, {...settings, ...(playerCount === 1 ? {gameMode:1} : {}),queueMode: 'fifo', draftMode: 'automatic'}, now, actorId)};
    });
  }
  ready(id, playerId) {
    return this.mutate(() => {
      const now = this.clock();
      this.advance(now);
      const g = this.rawGame(id);
      if (g.Status !== 'ready' || g.Deadline <= now) fail('This ready check has ended', 409);
      const updated = this.db.prepare('UPDATE InhouseMembers SET Ready=1 WHERE InhouseId=? AND PlayerId=?').run(id, playerId);
      if (!updated.changes) fail('You are not in this inhouse', 403);
      const players = this.members(id);
      if (players.every(p => p.ready)) {
        if (g.PlayerCount === 10) {
          this.db.prepare("UPDATE InhouseGames SET Status='drafting',Deadline=? WHERE InhouseId=?")
            .run(now + CAPTAIN_VOLUNTEER_MS, id);
        } else {
          const seeds = g.PlayerCount === 1 ? {A:players[0].playerId,B:null} : captains(players);
          this.assignCaptains(g, players, seeds, now);
        }
        this.audit('ready', null, id, {});
      }
      return {ok: true};
    });
  }
  volunteerCaptain(id, playerId, volunteer) {
    if (typeof volunteer !== 'boolean') fail('Choose whether to volunteer');
    return this.mutate(() => {
      const now = this.clock(), game = this.rawGame(id);
      if (!isCaptainSelection(game) || game.Deadline <= now) fail('Captain sign-up has ended', 409);
      if (!this.db.prepare('SELECT 1 FROM InhouseMembers WHERE InhouseId=? AND PlayerId=? AND Ready=1').get(id, playerId))
        fail('Only ready players in this inhouse can volunteer', 403);
      this.db.prepare('UPDATE InhouseMembers SET CaptainVolunteer=? WHERE InhouseId=? AND PlayerId=? AND CaptainVolunteer<>?')
        .run(Number(volunteer), id, playerId, Number(volunteer));
      if (volunteer) {
        const players = this.members(id);
        if (players.filter(player => player.captainVolunteer).length === 2)
          this.assignCaptains(game, players, selectVolunteerCaptains(players), now);
      }
      return {volunteer};
    });
  }
  assignCaptains(game, players, seeds, now) {
    const id = game.InhouseId;
    this.db.prepare('UPDATE InhouseGames SET CaptainA=?,CaptainB=? WHERE InhouseId=?').run(seeds.A, seeds.B, id);
    const assignSide = this.db.prepare('UPDATE InhouseMembers SET Side=? WHERE InhouseId=? AND PlayerId=?');
    for (const side of ['A', 'B']) assignSide.run(side, id, seeds[side]);
    this.audit('captains-selected', null, id, {captains:seeds, volunteers:players.filter(p => p.captainVolunteer).map(p => p.playerId)});
    if (game.DraftMode === 'automatic') {
      const teams = game.PlayerCount === 1 ? {sides:{[seeds.A]:'A'},positions:{}} : bestTeams(players, game.QueueMode, {}, seeds);
      this.finalize(id, teams, now);
      return;
    }
    const coinWinner = this.random(2) === 0 ? seeds.A : seeds.B;
    this.db.prepare("UPDATE InhouseGames SET Status='drafting',DraftCoinWinner=?,Deadline=? WHERE InhouseId=?")
      .run(coinWinner, now + 60000, id);
    this.audit('draft-coin-flip', null, id, {winnerId:coinWinner});
  }
  finalize(id, teams, now) {
    if (!teams) fail('No valid team assignment is available', 409);
    const g = this.rawGame(id);
    for (const [playerId, side] of Object.entries(teams.sides)) this.db.prepare('UPDATE InhouseMembers SET Side=?,Position=? WHERE InhouseId=? AND PlayerId=?')
      .run(side, teams.positions[playerId] || null, id, playerId);
    const firstCaptain = g.ChoiceCaptain ?? (g.PlayerCount === 1 || this.random(2) === 0 ? g.CaptainA : g.CaptainB);
    this.db.prepare(`UPDATE InhouseGames SET Status='awaiting_game',FormedAt=?,Deadline=NULL,
      ChoiceCaptain=?,ChoiceTurn=0,ChoiceDeadline=?,LobbyRadiantSide=NULL,FirstPickSide=NULL WHERE InhouseId=?`)
      .run(now, firstCaptain, now + 60000, id);
    this.audit('formed', null, id, {firstChoiceCaptain: firstCaptain});
  }
  chooseDraftInside(game, choices, choice, now, actorId = null) {
    if (!choices.options.includes(choice)) fail('Choose an available draft option', 400);
    if (choice === 'lobby_priority') {
      this.db.prepare('UPDATE InhouseGames SET ChoiceCaptain=?,Deadline=? WHERE InhouseId=?')
        .run(choices.captainId, now + 60000, game.InhouseId);
    } else {
      const choosesForA = choices.captainId === game.CaptainA;
      const firstSide = choosesForA === (choice === 'player_first') ? 'A' : 'B';
      const lobbyCaptain = game.ChoiceCaptain ?? (choosesForA ? game.CaptainB : game.CaptainA);
      this.db.prepare('UPDATE InhouseGames SET DraftFirstSide=?,ChoiceCaptain=?,Deadline=? WHERE InhouseId=?')
        .run(firstSide, lobbyCaptain, now + 60000, game.InhouseId);
    }
    this.audit('draft-choice', actorId, game.InhouseId, {captainId:choices.captainId, choice, automatic:actorId == null});
  }
  chooseDraft(id, actorId, body) {
    return this.mutate(() => {
      const now = this.clock(), game = this.rawGame(id), choices = draftChoices(game);
      if (!choices || game.Deadline <= now || body.step !== choices.step) fail('The draft choice has moved on', 409);
      if (Number(actorId) !== choices.captainId) fail('Only the current captain can choose', 403);
      this.chooseDraftInside(game, choices, body.choice, now, actorId);
      return {ok:true};
    });
  }
  chooseLobbyInside(id, value, now, actorId = null) {
    const g = this.rawGame(id), choices = lobbyChoices(g);
    if (g.Status !== 'awaiting_game' || !choices.pending || g.BotLaunchedAt) fail('Lobby choices have ended', 409);
    if (!choices.options.includes(value)) fail('Choose the remaining side or pick-order option', 400);
    const side = choices.captainId === g.CaptainA ? 'A' : 'B', other = side === 'A' ? 'B' : 'A';
    const radiant = ['radiant','dire'].includes(value) ? value === 'radiant' ? side : other : g.LobbyRadiantSide;
    const firstPick = ['first_pick','second_pick'].includes(value) ? value === 'first_pick' ? side : other : g.FirstPickSide;
    const complete = g.GameMode !== 2 || g.ChoiceTurn === 1;
    this.db.prepare(`UPDATE InhouseGames SET LobbyRadiantSide=?,FirstPickSide=?,ChoiceTurn=?,ChoiceDeadline=?,Deadline=? WHERE InhouseId=?`)
      .run(radiant, firstPick, complete ? 2 : 1, complete ? null : now + 60000, null, id);
    this.audit('lobby-choice', actorId, id, {captainId: choices.captainId, choice: value, automatic: actorId == null});
  }
  chooseLobby(id, actorId, body) {
    return this.mutate(() => {
      const now = this.clock(); this.advance(now);
      const g = this.rawGame(id), choices = lobbyChoices(g);
      if (!choices.pending || body.turn !== choices.turn) fail('The lobby choice has moved on', 409);
      if (Number(actorId) !== choices.captainId) fail('Only the current captain can choose', 403);
      this.chooseLobbyInside(Number(id), body.choice, now, actorId);
      return {ok: true};
    });
  }
  pickInside(id, playerId, now, actorId = null) {
    const g = this.rawGame(id), players = this.members(id), side = draftTurnSide(g.Turn, g.DraftFirstSide);
    const chosen = players.find(p => p.playerId === playerId);
    if (!chosen || chosen.side) fail('Choose an available player', 409);
    const fixed = Object.fromEntries(players.filter(p => p.side).map(p => [p.playerId, p.side]));
    const teams = bestTeams(players, g.QueueMode, {...fixed, [playerId]: side}, {A: g.CaptainA, B: g.CaptainB});
    if (!teams) fail('That pick would leave an invalid position assignment', 409);
    this.db.prepare('UPDATE InhouseMembers SET Side=?,PickNumber=? WHERE InhouseId=? AND PlayerId=?').run(side, g.Turn + 1, id, playerId);
    this.db.prepare('UPDATE InhouseGames SET Turn=Turn+1,Deadline=? WHERE InhouseId=?').run(now + 60000, id);
    this.audit('pick', actorId, id, {playerId, side, turn: g.Turn, automatic: actorId == null});
    if (g.Turn === PICK_ORDER.length - 1) this.finalize(id, teams, now);
  }
  pick(id, actorId, body) {
    return this.mutate(() => {
      const now = this.clock();
      this.advance(now);
      const g = this.rawGame(id);
      if (g.Status !== 'drafting' || body.turn !== g.Turn) fail('The draft has moved on. Refresh and try again.', 409);
      if (isCaptainSelection(g)) fail('Wait until the captains are selected', 409);
      if (draftChoices(g)) fail('Complete the coin-flip choices before drafting players', 409);
      const side = draftTurnSide(g.Turn, g.DraftFirstSide);
      if (Number(actorId) !== (side === 'A' ? g.CaptainA : g.CaptainB)) fail('Only the current captain can pick', 403);
      this.pickInside(Number(id), positiveId(body.playerId, 'player'), now, actorId);
      return {ok: true};
    });
  }
  cancelInside(g, reason, actorId, failedReady = false) {
    this.db.prepare("UPDATE InhouseGames SET Status='cancelled',Deadline=NULL,CancelReason=?,CompletedAt=? WHERE InhouseId=?")
      .run(reason, this.clock(), g.InhouseId);
    const availability = this.settings().availability;
    if (failedReady && isInhouseQueueEnabled(availability) && (availability === 'open' || g.QueueAvailability !== 'open')) {
      this.db.prepare(`DELETE FROM InhouseQueue WHERE InhouseId=? AND PlayerId IN
        (SELECT PlayerId FROM InhouseMembers WHERE InhouseId=? AND Ready=0)`).run(g.InhouseId, g.InhouseId);
      this.db.prepare('UPDATE InhouseQueue SET InhouseId=NULL,NextCheckAt=?,QueueCheckDeadline=NULL WHERE InhouseId=?')
        .run(this.clock() + QUEUE_CHECK_INTERVAL_MS, g.InhouseId);
      this.access.pruneQueue();
    } else this.db.prepare('DELETE FROM InhouseQueue WHERE InhouseId=?').run(g.InhouseId);
    this.audit('cancelled', actorId, g.InhouseId, {reason});
  }
  cancel(id, reason, actorId) {
    return this.mutate(() => {
      const g = this.rawGame(id);
      if (['completed', 'cancelled'].includes(g.Status)) fail('This inhouse has already ended', 409);
      this.cancelInside(g, reasonText(reason), actorId);
      this.advance(this.clock());
      return {ok: true};
    });
  }
  advance(now) {
    const choices = this.db.prepare("SELECT * FROM InhouseGames WHERE Status='awaiting_game' AND ChoiceTurn<2 AND ChoiceDeadline<=? ORDER BY InhouseId").all(now);
    for (const g of choices) {
      const options = lobbyChoices(g).options;
      this.chooseLobbyInside(g.InhouseId, options[this.random(options.length)], now);
    }
    const expired = this.db.prepare("SELECT * FROM InhouseGames WHERE Status IN ('ready','drafting') AND Deadline<=? ORDER BY InhouseId").all(now);
    for (const g of expired) {
      if (g.Status === 'ready') this.cancelInside(g, 'Ready check expired', null, true);
      if (g.Status === 'drafting') {
        if (isCaptainSelection(g)) {
          const players = this.members(g.InhouseId);
          this.assignCaptains(g, players, selectVolunteerCaptains(players), now);
          continue;
        }
        const choice = draftChoices(g);
        if (choice) {
          this.chooseDraftInside(g, choice, choice.options[this.random(choice.options.length)], now);
          continue;
        }
        const players = this.members(g.InhouseId), fixed = Object.fromEntries(players.filter(p => p.side).map(p => [p.playerId, p.side]));
        const playerId = autoPick(players, g.QueueMode, fixed, g.Turn, {A: g.CaptainA, B: g.CaptainB}, g.DraftFirstSide);
        if (!playerId) this.cancelInside(g, 'Draft has no valid completion', null);
        else this.pickInside(g.InhouseId, playerId, now);
      }
    }
    this.startSelection(now);
  }
  tick() {return this.mutate(() => this.advance(this.clock()));}
  validateMatch(g, match) {
    if (match.leagueId !== g.LeagueId) fail('Match uses a different inhouse ticket', 409);
    if (!match.players || match.players.length !== g.PlayerCount || new Set(match.players.map(p => p.playerId)).size !== g.PlayerCount) fail(`Match must identify all ${g.PlayerCount} players`, 409);
    const members = this.members(g.InhouseId), assigned = new Map(members.map(p => [p.playerId, p.side]));
    if (members.length !== g.PlayerCount) fail('Saved inhouse roster is incomplete', 409);
    let radiantSide = null;
    for (const p of match.players) {
      if (!assigned.has(p.playerId) || !['radiant', 'dire'].includes(p.side)) fail('Match participants do not match this inhouse', 409);
      const implied = p.side === 'radiant' ? assigned.get(p.playerId) : assigned.get(p.playerId) === 'A' ? 'B' : 'A';
      if (!implied || radiantSide && radiantSide !== implied) fail('Match teams do not match the drafted teams', 409);
      radiantSide = implied;
    }
    const latestStart = Math.max((g.LobbyJoinStartedAt ?? g.FormedAt) + g.LaunchMinutes * 60000, (g.BotLaunchedAt || 0) + 300000);
    if (g.BotLaunchedAt && g.LobbyRadiantSide && radiantSide !== g.LobbyRadiantSide) fail('Match sides differ from the captain choices', 409);
    if (match.startedAt && (match.startedAt < g.FormedAt - 120000 || match.startedAt > latestStart)) fail('Match start is outside this inhouse launch window', 409);
    return radiantSide;
  }
  applyMatch(id, match, {actorId = null, reason = null, correction = false} = {}) {
    return this.mutate(() => {
      const g = this.rawGame(id), matchId = positiveId(match.matchId, 'match');
      if (!['awaiting_game', 'playing', 'completed'].includes(g.Status)) fail('This inhouse cannot be linked in its current state', 409);
      if (g.ChoiceTurn < 2) fail('Complete the captain lobby choices before linking a match', 409);
      if (g.MatchId && g.MatchId !== matchId && !correction) fail('Inhouse is already linked', 409);
      if (this.db.prepare('SELECT 1 FROM InhouseGames WHERE MatchId=? AND InhouseId<>?').get(matchId, id)) fail('Match is already assigned to another inhouse', 409);
      const radiantSide = this.validateMatch(g, match);
      if (correction) reasonText(reason);
      // A draft-only/short remake must not award a rating outcome. Admins can
      // cancel it or correct the link to the replacement game using the two
      // agreed recovery controls.
      const finished = ['radiant', 'dire'].includes(match.winner) && match.duration >= (g.PlayerCount < 10 ? 1 : 300) && Boolean(match.startedAt);
      if (g.Status === 'completed' && !finished) fail('A resolved inhouse can only be corrected to a confirmed full-game result', 409);
      const winner = finished ? match.winner === 'radiant' ? radiantSide : radiantSide === 'A' ? 'B' : 'A' : null;
      if (g.MatchId === matchId && g.Winner === winner && g.RadiantSide === radiantSide) return {ok: true, completed: finished};
      this.db.prepare(`UPDATE InhouseGames SET MatchId=?,RadiantSide=?,Winner=?,StartedAt=?,Status=?,Deadline=NULL,CompletedAt=? WHERE InhouseId=?`)
        .run(matchId, radiantSide, winner, match.startedAt || g.StartedAt || this.clock(), finished ? 'completed' : 'playing', finished ? this.clock() : null, id);
      if (finished) {
        this.db.prepare('DELETE FROM InhouseQueue WHERE InhouseId=?').run(id);
        const latest = this.db.prepare("SELECT InhouseId FROM InhouseGames WHERE Status='completed' ORDER BY StartedAt DESC,MatchId DESC,InhouseId DESC LIMIT 1").get();
        if (g.Status !== 'completed' && latest.InhouseId === Number(id)) this.rateGame(Number(id));
        else this.reconcileRatings();
      }
      this.audit(correction ? 'match-corrected' : finished ? 'resolved' : 'linked', actorId, Number(id),
        {previousMatchId: g.MatchId, matchId, previousWinner: g.Winner, winner, reason});
      this.advance(this.clock());
      return {ok: true, completed: finished};
    });
  }
  rateGame(id) {
    const g = this.rawGame(id);
    const currentRating = this.db.prepare('SELECT Rating rating FROM InhousePlayers WHERE PlayerId=?');
    const roster = this.members(id).map(p => ({...p, ...currentRating.get(p.playerId)}));
    if (g.PlayerCount === 1) {
      for (const p of roster) this.db.prepare('UPDATE InhouseMembers SET RatingBefore=?,RatingAfter=?,RatingDelta=0,Expected=NULL,K=0 WHERE InhouseId=? AND PlayerId=?')
        .run(p.rating,p.rating,id,p.playerId);
      return;
    }
    const saveMember = this.db.prepare('UPDATE InhouseMembers SET RatingBefore=?,RatingAfter=?,RatingDelta=?,Expected=?,K=? WHERE InhouseId=? AND PlayerId=?');
    const savePlayer = this.db.prepare('UPDATE InhousePlayers SET Rating=?,Games=Games+1,Wins=Wins+?,Losses=Losses+? WHERE PlayerId=?');
    for (const change of ratingChanges(roster, g.Winner)) {
      const win = roster.find(p => p.playerId === change.playerId).side === g.Winner;
      saveMember.run(change.before, change.after, change.delta, change.expected, change.k, id, change.playerId);
      savePlayer.run(change.after, Number(win), Number(!win), change.playerId);
    }
  }
  reconcileRatings() {
    // Recalculate expected outcomes after a correction using each game's original
    // rating factor. Newly resolved games have no saved factor yet.
    const players = new Map(this.db.prepare('SELECT PlayerId FROM InhousePlayers').all().map(p => [p.PlayerId, {rating: 1000, games: 0, wins: 0, losses: 0}]));
    const games = this.db.prepare("SELECT InhouseId,Winner,PlayerCount FROM InhouseGames WHERE Status='completed' ORDER BY StartedAt,MatchId,InhouseId").all();
    const members = this.db.prepare(`SELECT PlayerId playerId, Side side, K savedK FROM InhouseMembers
      WHERE InhouseId=? ORDER BY JoinedAt,PlayerId`);
    const saveMember = this.db.prepare('UPDATE InhouseMembers SET RatingBefore=?,RatingAfter=?,RatingDelta=?,Expected=?,K=? WHERE InhouseId=? AND PlayerId=?');
    for (const g of games) {
      const roster = members.all(g.InhouseId).map(p => ({...p, ...players.get(p.playerId)}));
      if (g.PlayerCount === 1) {
        for (const p of roster) saveMember.run(p.rating,p.rating,0,null,0,g.InhouseId,p.playerId);
        continue;
      }
      for (const change of ratingChanges(roster, g.Winner)) {
        const state = players.get(change.playerId), side = roster.find(p => p.playerId === change.playerId).side;
        state.rating = change.after; state.games++;
        if (side === g.Winner) state.wins++; else state.losses++;
        saveMember.run(change.before, change.after, change.delta, change.expected, change.k, g.InhouseId, change.playerId);
      }
    }
    const savePlayer = this.db.prepare('UPDATE InhousePlayers SET Rating=?,Games=?,Wins=?,Losses=? WHERE PlayerId=?');
    for (const [id, p] of players) savePlayer.run(p.rating, p.games, p.wins, p.losses, id);
  }
  auditLog() {
    const names = new Map();
    const name = id => {
      if (!id) return null;
      if (!names.has(id)) names.set(id, this.access.playerName(id));
      return names.get(id);
    };
    return this.db.prepare("SELECT * FROM InhouseAudit WHERE Action<>'settings' ORDER BY AuditId DESC LIMIT 100").all().map(row => {
      const details = JSON.parse(row.DetailsJson);
      if (/^(vouch|community-manager)-(added|removed)$/.test(row.Action) && !details.playerName)
        details.playerName = name(details.playerId);
      return {id: row.AuditId, at: row.At, actorId: row.ActorId,
        actorName: details.actorName || name(row.ActorId), inhouseId: row.InhouseId, action: row.Action, details};
    });
  }
}
