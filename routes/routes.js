import express from 'express';
import passport from 'passport';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

import { checkAdmin, checkHeadAdmin, getAdminForSteamId } from '../middleware/checkAdmin.js';
import { isSiteManagerSteamId } from '../middleware/checkSiteManager.js';
import { createSiteManagementRouter } from './siteManagementRoutes.js';
import { createSiteAnalyticsRouter } from './siteAnalyticsRoutes.js';
import { excludedVisitor } from '../config/siteAnalytics.js';

import db from '../database.js';
import { playerCards, playerSeasonTeams, seasonCards, teamCards } from '../config/directoryStats.js';
import { playerPlacements } from '../config/playerPlacements.js';
import { teamLogoId, withTeamLogos } from '../config/teamLogos.js';
import dbBet from '../databaseBet.js';
import dbPublic from '../databasePublic.js';
import DraftGodStore from '../config/draftGodStore.js';
import { createDraftGodRouter } from './draftGodRoutes.js';
import { canUseDraftGod } from '../middleware/checkDraftGod.js';
import { publicSeasonRoutes, adminSeasonRoutes } from './seasonRoutes.js';
import { createAnalyticsRoutes } from './analyticsRoutes.js';
import { createBettingRoutes } from './bettingRoutes.js';
import { createAdminRosterRouter, createRosterChangeHandler, createTeamManagerRouter } from './rosterRoutes.js';
import { createRosterReplacementRequests } from '../config/rosterReplacementRequests.js';
import { createCaptainScheduleRequests } from '../config/captainScheduleRequests.js';
import { createAdminMatchRouter } from './adminMatchRoutes.js';
import {createPlayoffRouter} from './playoffRoutes.js';
import { createUpcomingGamesRouter } from './upcomingGamesRoutes.js';
import { readUpcomingSweepOdds } from '../betting/upcomingOdds.js';
import { createBettingRuntime, mutationRefresh } from '../betting/runtime.js';
import {matchImportStatus,trackedSeriesStatus} from '../config/matchResults.js';
import { classifyStandings, DEFAULT_LEAGUE_RULES,qualificationPools } from '../config/leagueRules.js';
import { createLiveMatchRouter } from './liveMatchRoutes.js';
import { getAppStandingsPayload } from './utility/standingsResponses.js';
import { createPlayerAwardsRouter } from './playerAwardsRoutes.js';
import { createWarehouseReportingRouter } from './warehouseReportingRoutes.js';
import { createLeagueGroupBoardRouter } from './leagueGroupBoardRoutes.js';
import { createLeagueRulesRouter } from './leagueRulesRoutes.js';
import { refreshQualificationSetup } from '../config/qualificationStore.js';
import {createQualificationStageRouter} from './qualificationStageRoutes.js';
import {createGroupStandingOrderRouter} from './groupStandingOrderRoutes.js';
import {readQualificationStage,readQualificationMatches,readTiebreakerOverrides,qualificationStageResponse} from '../config/tiebreakerStage.js';
import { createPlayerLoginRouter } from './playerLoginRoutes.js';
import {InhouseStore} from '../inhouses/store.js';
import {createInhouseRoutes} from './inhouseRoutes.js';
import {createLogoutHandler} from './authLogout.js';
import {createAdminSignupRouter} from './adminSignupRoutes.js';
import {createAdminMatchBrowserRouter} from './adminMatchBrowserRoutes.js';
import {createLeagueOverviewRouter} from './leagueOverviewRoutes.js';
import {createSurveyRoutes} from './surveyRoutes.js';
import {createSurveyStore} from '../config/surveyStore.js';
import {analyticsPlayerDirectory,initializeSiteAnalytics} from '../config/siteAnalytics.js';

import dotenv from 'dotenv';
dotenv.config();

const router = express.Router();
const surveyRoutes = createSurveyRoutes({store:createSurveyStore(db.db,{secret:process.env.SESSION_SECRET,
  audit:(type,message)=>db.recordAdminAudit(type,message)})});
router.use('/surveys',surveyRoutes.publicRoutes);
initializeSiteAnalytics(db.db);
const inhouseStore = new InhouseStore(db.db);
const restartInhouseWorker = process.platform === 'linux' && process.env.ENVIRONMENT !== 'DEV'
  ? () => promisify(execFile)('pm2', ['restart', 'inhouse-worker'], {timeout:10_000})
  : undefined;
const inhouseRoutes = createInhouseRoutes({store: inhouseStore, requireAdmin: checkAdmin,
  restartWorker: restartInhouseWorker,
  isAdmin:req=>Boolean(req.isAuthenticated?.()&&getAdminForSteamId(req.user?.id)),
  isOfficialTicket: id => Boolean(db.db.prepare('SELECT 1 FROM LeagueInfo WHERE LeagueId=? UNION SELECT 1 FROM LeagueSeasons WHERE ExternalLeagueId=? LIMIT 1').get(id, id)),
  playerName: (id, req) => db.db.prepare('SELECT PlayerName FROM PlayerInfo WHERE PlayerId=?').get(id)?.PlayerName || req.user?.displayName || `Player ${id}`});
export const inhouseUpdates = inhouseRoutes.stream;
router.use('/inhouses', inhouseRoutes.publicRoutes);
router.use('/admin/inhouses', checkAdmin, inhouseRoutes.adminRoutes);
const bettingRuntime = createBettingRuntime(db.db, dbBet.db, (type, message) => db.recordAdminAudit(type, message));
const { publicRoutes: publicBettingRoutes, adminRoutes: adminBettingRoutes } = createBettingRoutes({
  ...bettingRuntime, league: db.db, playerName: id => db.getPlayerInfo(id)?.[0]?.PlayerName || `Player ${id}`,
});
const replacementRequests = createRosterReplacementRequests({db:db.db,schedules:bettingRuntime.schedules});
const captainSchedules = createCaptainScheduleRequests({db:db.db,schedules:bettingRuntime.schedules});
const rosterRoutes = createAdminRosterRouter({league:db.db,schedules:bettingRuntime.schedules,requests:replacementRequests});
router.use('/team-manager',createTeamManagerRouter({league:db.db,requests:replacementRequests,captainSchedules}));
adminBettingRoutes.post('/seasons/:seasonId/roster-changes', createRosterChangeHandler({schedules: bettingRuntime.schedules}));
const { adminRoutes: adminAnalyticsRoutes, publicRoutes: publicAnalyticsRoutes, highlightRoutes } = createAnalyticsRoutes({
  audit: (type, message) => db.recordAdminAudit(type, message),
});
router.use(createWarehouseReportingRouter(db.db));
router.use(createUpcomingGamesRouter({league: db.db,
  readOdds: (games, now) => readUpcomingSweepOdds({...bettingRuntime, league: db.db}, games, now)}));
router.use(createPlayerLoginRouter(db.db, steamId => db.steamId64ToAccountId(steamId)));
router.use(createPlayerAwardsRouter(playerId => db.getPlayerAwards(playerId), () => db.getAwardsCatalog()));
router.use('/site-analytics', createSiteAnalyticsRouter({
  excluded: req => excludedVisitor(req) || Boolean(getAdminForSteamId(req.user?.id)),
}));
const STEAM_ID64_BASE = BigInt('76561197960265728');

function resolveActiveLeague() {
  const active = db.getActiveLeague();
  let leagueId = active?.[0]?.LeagueId;

  if (!leagueId) {
    const recent = db.getCurrentLeague();
    leagueId = recent?.[0]?.LeagueId;
  }

  return leagueId;
}
const DRAFT_ADMIN_PLAYER_ID = process.env.ADMIN_ID || '49219700';

function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function positiveInteger(value) {
  const raw = String(value ?? '').trim();
  const number = Number(raw);
  return /^\d+$/.test(raw) && Number.isSafeInteger(number) && number > 0 ? number : null;
}

function resolveAccountIdFromSteamId(steamId64) {
  return (BigInt(steamId64) - STEAM_ID64_BASE).toString();
}

router.get('/auth/steam',
  (req, res, next) => {
    const returnTo = req.query.returnTo;
    if (typeof returnTo === 'string' && (/^\/signup\/\d+$/.test(returnTo) || /^\/surveys\/[a-f0-9]{24}$/.test(returnTo) || returnTo === '/inhouses') && req.session) {
      req.session.signupReturnTo = returnTo;
      return req.session.save(error => error ? next(error) : next());
    }
    return next();
  },
  passport.authenticate('steam')
);

router.get('/auth/steam/return',
  passport.authenticate('steam', { failureRedirect: '/', keepSessionInfo: true }),
  (req, res, next) => {
    db.login(req.user.displayName, req.user.id, new Date().toISOString());
    const accountId = resolveAccountIdFromSteamId(req.user.id);
    const canDraftGod = canUseDraftGod(db.db, req.user.id);
    const destination = req.session?.signupReturnTo || '/dashboard';
    if (req.session) delete req.session.signupReturnTo;

    const redirectToDashboard = () => {
      if (process.env.ENVIRONMENT === 'DEV') {
        res.redirect(`http://localhost:${process.env.FRONTEND_PORT}${destination}`);
      } else if (process.env.ENVIRONMENT === 'PROD') {
        res.redirect(`https://www.leagueoflads.com${destination}`);
      } else {
        res.redirect(destination);
      }
    };

    if (!req.session) {
      redirectToDashboard();
      return;
    }

    req.session.accountId = accountId;
    req.session.canDraftGod = canDraftGod;
    req.session.save(error => {
      if (error) return next(error);
      redirectToDashboard();
    });
  }
);

router.get('/auth/user', (req, res) => {
  if (req.isAuthenticated() && req.user) {
    const accountId = resolveAccountIdFromSteamId(req.user.id);
    const canDraftGod = canUseDraftGod(db.db, req.user.id);

    const admin = getAdminForSteamId(req.user.id);

    // You can customize what user info to send here
    res.set('Cache-Control', 'no-store').json({
      steamid: req.user.id,
      accountId,
      ...db.getPlayerLoginState(accountId),
      personaname: req.user.displayName,
      avatar: req.user.photos[2]?.value || req.user.photos[0]?.value,
      profileurl: req.user._json?.profileurl || '',
      canDraftGod,
      isAdmin: Boolean(admin),
      isHeadAdmin: Boolean(admin?.HeadAdmin),
      isSiteManager: isSiteManagerSteamId(req.user.id),
    });
  } else {
    res.status(401).json({ error: 'Not logged in' });
  }
});

const logoutHandler = createLogoutHandler({removeWaiting: id => inhouseStore.leaveOnLogout(id)});
router.get('/auth/logout', logoutHandler);

router.post('/nameChange', (req, res) => {

  if (!req.isAuthenticated() || !req.user) {
    return res.status(401).json({ error: 'Not logged in' });
  }

  const newName = req.body?.newName;
  if (typeof newName !== 'string' || !newName.trim()) {
    return res.status(400).json({ error: 'Invalid name' });
  }

   try {
    const userId = db.steamId64ToAccountId(req.user.id);
    const result = db.changeName(userId, newName);
    if (!result.success) {
      return res.status(result.status || 400).json({ error: result.message, nextNameChangeAt: result.nextNameChangeAt });
    }

    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/dashboard', (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/');
  const user = req.user;
  res.send(`
    <h1>Hello, ${user.displayName}</h1>
    <img src="${user.photos[2]?.value}" />
    <p>SteamID: ${user.id}</p>
    <a href="/logout">Logout</a>
  `);
});

router.get('/rules', (req, res) => {
  try {
    res.json({ rules: db.getSiteRules() });
  } catch (err) {
    console.error('Failed to load rules:', err);
    res.status(500).json({ error: 'Failed to load rules' });
  }
});

router.use(publicSeasonRoutes);
router.use('/analytics', publicAnalyticsRoutes);
router.use('/betting', publicBettingRoutes);
const draftGodStore = new DraftGodStore(db.db);
router.use('/site-management', createSiteManagementRouter({ bettingRoutes: adminBettingRoutes, draftWorkspaces: draftGodStore.workspaces,
  leagueAnalyticsRoutes: adminAnalyticsRoutes, onMutation: mutationRefresh,
  viewerDirectory:()=>analyticsPlayerDirectory(db.db) }));

router.use('/admin', checkAdmin);
router.use('/admin/surveys',surveyRoutes.adminRoutes);
router.use('/admin', mutationRefresh);
router.use('/admin',createGroupStandingOrderRouter({db:db.db,getActiveLeague:()=>db.getActiveLeague()?.[0],
  getGroups:id=>db.getLeagueSetup(id),getRules:id=>db.getLeagueRules(id),
  audit:(type,message)=>db.recordAdminAudit(type,message)}));
router.use('/admin',createQualificationStageRouter({db:db.db,getActiveLeague:()=>db.getActiveLeague()?.[0],
  getRules:id=>db.getLeagueRules(id),getGroups:id=>db.getLeagueSetup(id),getLastMatch:()=>db.getLastMatchForActiveLeague()?.[0],
  getUnlinkedCount:id=>db.getUnlinkedRosterCount(id),
  audit:(type,message)=>db.recordAdminAudit(type,message)}));
router.use('/admin',createLeagueRulesRouter({db:db.db,getActiveLeague:()=>db.getActiveLeague()?.[0],
  getRules:id=>db.getLeagueRules(id),saveRules:(id,rules)=>db.saveLeagueRules(id,rules),
  changed:leagueId=>refreshQualificationSetup(db.db,bettingRuntime.schedules,leagueId)}));
router.use('/admin', createLeagueGroupBoardRouter({db:db.db,
  getActiveLeague:()=>db.getActiveLeague()?.[0],getGroups:id=>db.getLeagueSetup(id),
  getAvailableTeams:id=>db.getLeagueMatchTeams(id),rebuild:id=>db.rebuildLeagueGroupStandings(id),
  getUnregisteredTeams:id=>db.seasons.unregisteredTeams(id),
  getRoster:(leagueId,team)=>{
    const declared=team.TeamSubmissionId!=null?db.seasons.rosters.forSubmission(team.TeamSubmissionId)
      :team.TeamId>0?db.seasons.rosters.forTeam(team.TeamId,leagueId):null;
    if(Number(declared?.LeagueId)===Number(leagueId))return declared;
    return team.TeamId>0?db.seasons.rosters.latestMatchLineup(team.TeamId,leagueId):null;
  },
  audit:(type,message)=>db.recordAdminAudit(type,message)}));
router.use('/admin/rosters', rosterRoutes);
router.use('/admin/league-overview',createLeagueOverviewRouter({league:db.db}));
router.use('/admin/match-records',createAdminMatchBrowserRouter({league:db.db,activeLeague:()=>db.getActiveLeague()?.[0]}));
router.use('/admin/matches', createAdminMatchRouter({league:db.db,schedules:bettingRuntime.schedules,captainSchedules,
  includeLocalTests:bettingRuntime.book.localTesting}));
router.use('/admin/seasons', adminSeasonRoutes);
router.use('/admin/signups',createAdminSignupRouter({league:db.db}));
router.use('/admin/analytics', highlightRoutes);

router.get('/admin/auditLog', (req, res) => {
  const beforeId = req.query.before === undefined ? null : Number(req.query.before);
  if (beforeId !== null && (!Number.isSafeInteger(beforeId) || beforeId < 1)) {
    return res.status(400).json({ error: 'Invalid audit log cursor' });
  }
  const rawSearch = req.query.search;
  if (rawSearch !== undefined && (typeof rawSearch !== 'string' || rawSearch.length > 120)) {
    return res.status(400).json({ error: 'Invalid audit log search' });
  }
  const search = rawSearch?.trim() || '';
  try {
    return res.json(db.getAdminAuditLog(beforeId, search));
  } catch (err) {
    console.error('Failed to load admin audit log:', err);
    return res.status(500).json({ error: 'Failed to load audit log' });
  }
});

router.get('/admin/adjustedPlayers', (req, res) => {
  const search = req.query.search ?? '';
  if (typeof search !== 'string' || search.length > 120) {
    return res.status(400).json({ error: 'Invalid search' });
  }
  try {
    return res.json({ players: db.getAdjustedPlayers(search.trim()) });
  } catch (err) {
    console.error('Failed to load adjusted players:', err);
    return res.status(500).json({ error: 'Failed to load adjusted players' });
  }
});

router.get('/admin/adjustedPlayers/candidates', (req, res) => {
  const search = req.query.search ?? '';
  if (typeof search !== 'string' || search.length > 120) {
    return res.status(400).json({ error: 'Invalid search' });
  }
  try {
    return res.json({ players: db.getAdjustedPlayerCandidates(search.trim()) });
  } catch (err) {
    console.error('Failed to load player candidates:', err);
    return res.status(500).json({ error: 'Failed to load players' });
  }
});

router.post('/admin/adjustedPlayers', (req, res) => {
  const playerId = positiveInteger(req.body?.playerId);
  const mmr = positiveInteger(req.body?.adjustedMMR);
  if (!playerId || !mmr || mmr <= 5500) return res.status(400).json({ error: 'Select a player and enter an MMR greater than 5,500' });
  try {
    return res.status(201).json({ player: db.addAdjustedPlayer(playerId, mmr) });
  } catch (err) {
    if (err.code === 'PLAYER_NOT_FOUND') return res.status(404).json({ error: err.message });
    if (err.code === 'ADJUSTMENT_EXISTS' || err.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: 'Player already has an adjusted MMR' });
    }
    console.error('Failed to add adjusted player:', err);
    return res.status(500).json({ error: 'Failed to add adjusted player' });
  }
});

router.patch('/admin/adjustedPlayers/:playerId', (req, res) => {
  const playerId = positiveInteger(req.params.playerId);
  const mmr = positiveInteger(req.body?.adjustedMMR);
  if (!playerId || !mmr || mmr <= 5500) return res.status(400).json({ error: 'Enter a valid player ID and an MMR greater than 5,500' });
  try {
    const player = db.updateAdjustedPlayer(playerId, mmr);
    if (!player) return res.status(404).json({ error: 'Adjusted player not found' });
    return res.json({ player });
  } catch (err) {
    console.error('Failed to update adjusted player:', err);
    return res.status(500).json({ error: 'Failed to update adjusted player' });
  }
});

router.delete('/admin/adjustedPlayers/:playerId', (req, res) => {
  const playerId = positiveInteger(req.params.playerId);
  if (!playerId) return res.status(400).json({ error: 'Invalid player ID' });
  try {
    const player = db.removeAdjustedPlayer(playerId);
    if (!player) return res.status(404).json({ error: 'Adjusted player not found' });
    return res.json({ player });
  } catch (err) {
    console.error('Failed to remove adjusted player:', err);
    return res.status(500).json({ error: 'Failed to remove adjusted player' });
  }
});

router.post('/admin/rules', (req, res) => {
  const ruleText = req.body?.text;
  const itemType = req.body?.itemType ?? 'rule';
  if (itemType !== 'rule' && itemType !== 'header') {
    return res.status(400).json({ error: 'Invalid rules item type' });
  }
  const maxLength = itemType === 'header' ? 120 : 2000;
  if (typeof ruleText !== 'string' || !ruleText.trim() || ruleText.trim().length > maxLength) {
    return res.status(400).json({ error: `${itemType === 'header' ? 'Header' : 'Rule'} text must be between 1 and ${maxLength} characters` });
  }
  try {
    const rule = db.db.transaction(() => {
      const created = db.addSiteRule(ruleText.trim(), itemType);
      db.recordAdminAudit(itemType === 'header' ? 'Rule Header Add' : 'Rule Add', `Added ${itemType} ${created.RuleId}`);
      return created;
    })();
    return res.status(201).json({ rule });
  } catch (err) {
    console.error('Failed to add rule:', err);
    return res.status(500).json({ error: 'Failed to add rule' });
  }
});

router.patch('/admin/rules/:ruleId', (req, res) => {
  const ruleId = Number(req.params.ruleId);
  const ruleText = req.body?.text;
  if (!Number.isSafeInteger(ruleId) || ruleId < 1) return res.status(400).json({ error: 'Invalid rule ID' });
  try {
    const rule = db.db.transaction(() => {
      const existing = db.getSiteRules().find((item) => item.RuleId === ruleId);
      if (!existing) return null;
      const maxLength = existing.ItemType === 'header' ? 120 : 2000;
      if (typeof ruleText !== 'string' || !ruleText.trim() || ruleText.trim().length > maxLength) {
        const error = new Error(`${existing.ItemType === 'header' ? 'Header' : 'Rule'} text must be between 1 and ${maxLength} characters`);
        error.code = 'INVALID_RULE_TEXT';
        throw error;
      }
      const updated = db.updateSiteRule(ruleId, ruleText.trim());
      if (updated) db.recordAdminAudit(existing.ItemType === 'header' ? 'Rule Header Edit' : 'Rule Edit', `Updated ${existing.ItemType} ${ruleId}`);
      return updated;
    })();
    return rule ? res.json({ rule }) : res.status(404).json({ error: 'Rule not found' });
  } catch (err) {
    if (err.code === 'INVALID_RULE_TEXT') return res.status(400).json({ error: err.message });
    console.error('Failed to update rule:', err);
    return res.status(500).json({ error: 'Failed to update rule' });
  }
});

router.delete('/admin/rules/:ruleId', (req, res) => {
  const ruleId = Number(req.params.ruleId);
  if (!Number.isSafeInteger(ruleId) || ruleId < 1) return res.status(400).json({ error: 'Invalid rule ID' });
  try {
    const deleted = db.db.transaction(() => {
      const existing = db.getSiteRules().find((item) => item.RuleId === ruleId);
      const removed = db.deleteSiteRule(ruleId);
      if (removed) db.recordAdminAudit(existing?.ItemType === 'header' ? 'Rule Header Delete' : 'Rule Delete', `Deleted ${existing?.ItemType || 'rule'} ${ruleId}`);
      return removed;
    })();
    return deleted
      ? res.json({ success: true })
      : res.status(404).json({ error: 'Rule not found' });
  } catch (err) {
    console.error('Failed to delete rule:', err);
    return res.status(500).json({ error: 'Failed to delete rule' });
  }
});

router.post('/admin/rules/:ruleId/move', (req, res) => {
  const ruleId = Number(req.params.ruleId);
  const direction = req.body?.direction;
  if (!Number.isSafeInteger(ruleId) || ruleId < 1) return res.status(400).json({ error: 'Invalid rule ID' });
  if (direction !== 'up' && direction !== 'down') return res.status(400).json({ error: 'Direction must be up or down' });
  try {
    const moved = db.db.transaction(() => {
      const result = db.moveSiteRule(ruleId, direction);
      if (result) db.recordAdminAudit('Rule Reorder', `Moved rule ${ruleId} ${direction}`);
      return result;
    })();
    if (moved === null) return res.status(404).json({ error: 'Rule not found' });
    return res.json({ rules: db.getSiteRules() });
  } catch (err) {
    console.error('Failed to reorder rules:', err);
    return res.status(500).json({ error: 'Failed to reorder rules' });
  }
});

router.put('/admin/rules/order', (req, res) => {
  try {
    const rules = db.db.transaction(() => {
      const ordered = db.reorderSiteRules(req.body?.ruleIds);
      db.recordAdminAudit('Rule Reorder', `Reordered rules: ${ordered.map((rule) => rule.RuleId).join(', ')}`);
      return ordered;
    })();
    return res.json({ rules });
  } catch (err) {
    if (err.code === 'RULE_ORDER_CONFLICT') return res.status(409).json({ error: err.message });
    console.error('Failed to reorder rules:', err);
    return res.status(500).json({ error: 'Failed to reorder rules' });
  }
});

router.get('/admin', (req, res) => {
  res.json({ message: 'Welcome to the admin portal!' });
});

router.get('/admin/requests', (req, res) => {
  try {
    return res.json({ requests: db.getRequests() });
  } catch (err) {
    console.error('Failed to load requests:', err);
    return res.status(500).json({ error: 'Failed to load requests' });
  }
});

router.delete('/admin/requests/:problemId', (req, res) => {
  const problemId = Number(req.params.problemId);
  if (!Number.isSafeInteger(problemId) || problemId < 1) {
    return res.status(400).json({ error: 'Invalid request ID' });
  }
  try {
    if (!db.deleteRequest(problemId, req.admin.AdminPlayerId)) {
      return res.status(404).json({ error: 'Request not found' });
    }
    return res.json({ success: true });
  } catch (err) {
    console.error('Failed to delete request:', err);
    return res.status(500).json({ error: 'Failed to delete request' });
  }
});

router.get('/admin/admins', (req, res) => {
  try {
    return res.json({ admins: db.getAdmins(), canManageAdmins: Boolean(req.admin.HeadAdmin) });
  } catch (err) {
    console.error('Failed to load admins:', err);
    return res.status(500).json({ error: 'Failed to load admins' });
  }
});

router.get('/admin/adminCandidates', checkHeadAdmin, (req, res) => {
  try {
    return res.json({ players: db.getAdminCandidates() });
  } catch (err) {
    console.error('Failed to load admin candidates:', err);
    return res.status(500).json({ error: 'Failed to load players' });
  }
});

router.post('/admin/admins', checkHeadAdmin, (req, res) => {
  const rawId = String(req.body?.adminPlayerId ?? '').trim();
  const playerId = Number(rawId);
  const headAdmin = req.body?.headAdmin ?? false;

  if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(playerId) || playerId <= 0) {
    return res.status(400).json({ error: 'Enter a valid Steam Steam ID (not a 64-bit Steam ID)' });
  }
  if (typeof headAdmin !== 'boolean') {
    return res.status(400).json({ error: 'Admin role must be a boolean' });
  }

  try {
    const admin = db.addAdmin(playerId, headAdmin, req.admin.AdminPlayerId);
    return res.status(201).json({ admin });
  } catch (err) {
    if (err.code === 'PLAYER_NOT_FOUND') {
      return res.status(404).json({ error: 'Player not found in PlayerInfo' });
    }
    if (err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'This player ID is already an admin' });
    }
    console.error('Failed to add admin:', err);
    return res.status(500).json({ error: 'Failed to add admin' });
  }
});

router.post('/admin/admins/manual', checkHeadAdmin, (req, res) => {
  const rawId = String(req.body?.adminPlayerId ?? '').trim();
  const playerId = Number(rawId);
  const playerName = String(req.body?.adminPlayerName ?? '').trim();
  const headAdmin = req.body?.headAdmin ?? false;

  if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(playerId) || playerId <= 0) {
    return res.status(400).json({ error: 'Enter a valid Steam Steam ID (not a 64-bit Steam ID)' });
  }
  if (!playerName || playerName.length > 60) {
    return res.status(400).json({ error: 'Account name must be between 1 and 60 characters' });
  }
  if (typeof headAdmin !== 'boolean') {
    return res.status(400).json({ error: 'Admin role must be a boolean' });
  }

  try {
    const admin = db.addManualAdmin(playerId, playerName, headAdmin, req.admin.AdminPlayerId);
    return res.status(201).json({ admin });
  } catch (err) {
    if (err.code === 'ADMIN_EXISTS' || err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
        err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'This player ID is already an admin' });
    }
    if (err.code === 'PLAYER_IN_PLAYERINFO') return res.status(409).json({ error: err.message });
    console.error('Failed to add manual admin:', err);
    return res.status(500).json({ error: 'Failed to add admin' });
  }
});

router.patch('/admin/admins/:playerId', checkHeadAdmin, (req, res) => {
  const rawId = req.params.playerId;
  const playerId = Number(rawId);
  const headAdmin = req.body?.headAdmin;
  if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(playerId) || playerId <= 0) {
    return res.status(400).json({ error: 'Invalid admin player ID' });
  }
  if (typeof headAdmin !== 'boolean') {
    return res.status(400).json({ error: 'Admin role must be a boolean' });
  }

  try {
    const admin = db.setAdminRole(playerId, headAdmin, req.admin.AdminPlayerId);
    if (!admin) return res.status(404).json({ error: 'Admin not found' });
    return res.json({ admin });
  } catch (err) {
    if (err.code === 'LAST_HEAD_ADMIN') return res.status(409).json({ error: err.message });
    console.error('Failed to change admin role:', err);
    return res.status(500).json({ error: 'Failed to change admin role' });
  }
});

router.delete('/admin/admins/:playerId', checkHeadAdmin, (req, res) => {
  const rawId = req.params.playerId;
  const playerId = Number(rawId);
  if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(playerId) || playerId <= 0) {
    return res.status(400).json({ error: 'Invalid admin player ID' });
  }

  try {
    const removed = db.removeAdmin(playerId, req.admin.AdminPlayerId);
    if (!removed) return res.status(404).json({ error: 'Admin not found' });
    return res.json({ removed });
  } catch (err) {
    if (err.code === 'HEAD_ADMIN_REMOVAL') return res.status(409).json({ error: err.message });
    console.error('Failed to remove admin:', err);
    return res.status(500).json({ error: 'Failed to remove admin' });
  }
});

router.get('/admin/activeLeague', checkAdmin, (req, res) => {
  try {
    const league = db.getActiveLeague()?.[0] || null;
    res.json({ league });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load active league' });
  }
});

router.post('/admin/leagues', checkAdmin, (req, res) => {
  return res.status(409).json({ error: 'Create a season in League Overview, then start it with an external League ID' });
});

const liveMatchRoutes=createLiveMatchRouter(db);
export const liveMatchUpdates=liveMatchRoutes.liveUpdates;
router.use(liveMatchRoutes);

router.get('/app/standings', async (req, res) => {
  try {
    const rawLeagueId = req.query.leagueId || resolveActiveLeague();
    const leagueId = Number(rawLeagueId);
    const hasGroupFilter = req.query.groupId !== undefined;
    const groupId = hasGroupFilter ? Number(req.query.groupId) : null;

    if (!rawLeagueId) {
      return res.json({
        generatedAt: new Date().toISOString(),
        leagueId: null,
        rules: null,
        groups: [],
        qualification: {
          upperBracket: [],
          tiebreaker: [],
          lowerBracket: [],
          eliminated: [],
        },
      });
    }

    if (!Number.isSafeInteger(leagueId) || leagueId <= 0) {
      return res.status(400).json({ error: 'Invalid league id' });
    }

    if (hasGroupFilter && (!Number.isSafeInteger(groupId) || groupId <= 0)) {
      return res.status(400).json({ error: 'Invalid group id' });
    }

    return res.json(await getAppStandingsPayload(db, leagueId, { groupId }));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to load app standings' });
  }
});

router.use('/draft-lab', createDraftGodRouter(draftGodStore));

router.post('/admin/updateMatchTeams', (req, res) => {
  
  const matchId = req.body.matchId;
  const teamRad = req.body.team1;
  const teamDire = req.body.team2;
  const winnerId = req.body.winner;

  const originalTeamRad = req.body.team1Old;
  const originalTeamDire = req.body.team2Old;
  const leagueId = req.body.leagueId === undefined ? null : positiveInteger(req.body.leagueId);
  if (req.body.leagueId !== undefined && !leagueId) return res.status(400).json({error:'Invalid season'});

  try {
    // Call your DB function that handles validation & update
    const seriesOptions={
      ...(Object.hasOwn(req.body,'seriesId')?{seriesId:req.body.seriesId}:{}),
      ...(Object.hasOwn(req.body,'originalSeriesId')?{originalSeriesId:req.body.originalSeriesId}:{}),
    };
    const result = db.adminUpdateMatch(matchId, teamRad, teamDire, winnerId, originalTeamRad, originalTeamDire, leagueId, seriesOptions);
    if (!result.success) {

      return res.status(result.status || 400).json({ error: result.message });
    }

    res.json({ success: true, seriesId: result.seriesId});
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/admin/unmatchedMatchTeams', checkAdmin, (req, res) => {
  try {
    const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
    return res.json({ leagueId: leagueId || null,
      teams: leagueId ? db.adminUnmatchedMatchTeams(leagueId) : [] });
  } catch (err) {
    console.error('Failed to load unmatched match teams:', err);
    return res.status(500).json({ error: 'Failed to check match team IDs' });
  }
});

router.get('/admin/recordTeams', checkAdmin, (req,res) => {
  const requested=req.query.leagueId;
  if(requested!==undefined&&!positiveInteger(requested))return res.status(400).json({error:'Select a season'});
  const leagueId=requested===undefined?db.getActiveLeague()?.[0]?.LeagueId:positiveInteger(requested);
  if(!leagueId)return res.json({teams:[]});
  if(!db.queryDatabase('SELECT 1 FROM LeagueInfo WHERE LeagueId=?',[leagueId]).length)return res.status(404).json({error:'Season not found'});
  return res.json({teams:db.adminCurrentTeams(leagueId)});
});

router.get('/admin/matchTeamIdOptions', checkAdmin, (req, res) => {
  try {
    const leagueId=req.query.leagueId===undefined?null:positiveInteger(req.query.leagueId);
    if(req.query.leagueId!==undefined&&!leagueId)return res.status(400).json({error:'Invalid season'});
    const league = leagueId ? db.queryDatabase('SELECT LeagueId,LeagueName FROM LeagueInfo WHERE LeagueId=?',[leagueId])[0] : db.getActiveLeague()?.[0] || null;
    if(leagueId&&!league)return res.status(404).json({error:'Season not found'});
    if (!league) return res.json({ league: null, sources: [], targets: [] });
    const teams = db.adminCurrentTeams(league.LeagueId);
    const linkedIds = new Set(db.queryDatabase(
      'SELECT TeamId FROM LeagueRosterEntries WHERE LeagueId = ? AND TeamId IS NOT NULL',
      [league.LeagueId]
    ).map((row) => row.TeamId));
    return res.json({
      league,
      sources: teams.filter((team) => team.GroupId == null && Number(team.MatchesPlayed) > 0 &&
        !linkedIds.has(team.TeamId)),
      targets: teams.filter((team) => team.GroupId != null),
    });
  } catch (err) {
    console.error('Failed to load team ID replacement options:', err);
    return res.status(500).json({ error: 'Failed to load team IDs' });
  }
});

router.post('/admin/replaceMatchTeamId', checkAdmin, (req, res) => {
  const sourceId = Number(req.body?.sourceId);
  const targetId = Number(req.body?.targetId);
  if (![sourceId, targetId].every((id) => Number.isSafeInteger(id) && id > 0) || sourceId === targetId) {
    return res.status(400).json({ error: 'Select two different valid team IDs' });
  }
  const leagueId = req.body.leagueId===undefined ? db.getActiveLeague()?.[0]?.LeagueId : positiveInteger(req.body.leagueId);
  if (!leagueId) return res.status(400).json({ error: 'Select a valid season' });
  if (!db.queryDatabase('SELECT 1 FROM LeagueInfo WHERE LeagueId=?',[leagueId]).length) return res.status(404).json({error:'Season not found'});
  try {
    const updated = db.replaceUngroupedMatchTeamId(leagueId, sourceId, targetId);
    return res.json({ success: true, ...updated });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('Failed to replace match team ID:', err);
    return res.status(500).json({ error: 'Failed to replace team ID' });
  }
});

router.get('/admin/currentLeagueTeams', checkAdmin, (req, res) => {
  try {

    const result = db.adminEditableTeams();

      res.json({ result });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/admin/standingsGroups', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  if (!leagueId) return res.json({ groups: [] });
  const groups = db.queryDatabase(
    'SELECT GroupId, GroupName FROM GroupNames WHERE LeagueId = ? ORDER BY GroupId',
    [leagueId]
  );
  return res.json({ groups });
});

router.post('/admin/leagueSetup/groups', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  const groupName = String(req.body?.groupName || '').trim();
  if (!leagueId) return res.status(400).json({ error: 'No active league' });
  if (!groupName || groupName.length > 60) {
    return res.status(400).json({ error: 'Enter a group name of 1-60 characters' });
  }
  try {
    const group = db.db.transaction(() => {
      const duplicate = db.db.prepare(`SELECT 1 FROM GroupNames
        WHERE LeagueId = ? AND GroupName = ? COLLATE NOCASE`).get(leagueId, groupName);
      if (duplicate) return null;
      const groupId = db.db.prepare(`SELECT COALESCE(MAX(GroupId), 0) + 1 AS NextId
        FROM GroupNames WHERE LeagueId = ?`).get(leagueId).NextId;
      db.db.prepare(`INSERT INTO GroupNames (LeagueId, GroupId, GroupName)
        VALUES (?, ?, ?)`).run(leagueId, groupId, groupName);
      db.recordAdminAudit(
        'Group Add', `League ${leagueId}: added group ${groupId} (${groupName})`
      );
      return { GroupId: groupId, GroupName: groupName, LeagueId: leagueId };
    })();
    if (!group) return res.status(409).json({ error: 'That group name already exists' });
    return res.status(201).json({ group });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to add group' });
  }
});

router.patch('/admin/leagueSetup/groups/:groupId', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  const groupId = Number(req.params.groupId);
  const groupName = String(req.body?.groupName || '').trim();
  if (!leagueId || !Number.isSafeInteger(groupId) || groupId <= 0 ||
      !groupName || groupName.length > 60) {
    return res.status(400).json({ error: 'Invalid group or name' });
  }
  const duplicate = db.db.prepare(`SELECT 1 FROM GroupNames
    WHERE LeagueId = ? AND GroupId <> ? AND GroupName = ? COLLATE NOCASE`
  ).get(leagueId, groupId, groupName);
  if (duplicate) return res.status(409).json({ error: 'That group name already exists' });
  const result = db.db.prepare(`UPDATE GroupNames SET GroupName = ?
    WHERE LeagueId = ? AND GroupId = ?`).run(groupName, leagueId, groupId);
  if (!result.changes) return res.status(404).json({ error: 'Group not found' });
  db.recordAdminAudit(
    'Group Rename', `League ${leagueId}: group ${groupId} renamed ${groupName}`
  );
  return res.json({ success: true });
});

router.post('/admin/leagueRosterEntries', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  const groupId = Number(req.body?.groupId);
  const displayName = String(req.body?.displayName || '').trim();
  if (!leagueId) return res.status(400).json({ error: 'No active league' });
  if (!Number.isSafeInteger(groupId) || groupId <= 0 || !displayName || displayName.length > 60) {
    return res.status(400).json({ error: 'Enter a group and a team name of 1–60 characters' });
  }
  try {
    const entry = db.db.transaction(() => {
      const group = db.db.prepare('SELECT 1 FROM GroupNames WHERE LeagueId = ? AND GroupId = ?')
        .get(leagueId, groupId);
      if (!group) return null;
      const order = db.db.prepare(`SELECT COALESCE(MAX(SortOrder), 0) + 1 AS NextOrder
        FROM LeagueRosterEntries WHERE LeagueId = ? AND GroupId = ?`).get(leagueId, groupId).NextOrder;
      const result = db.db.prepare(`INSERT INTO LeagueRosterEntries
        (LeagueId, GroupId, DisplayName, SortOrder) VALUES (?, ?, ?, ?)`
      ).run(leagueId, groupId, displayName, order);
      db.recordAdminAudit(
        'League Roster Add', `League ${leagueId}, group ${groupId}: added ${displayName}`
      );
      return db.db.prepare('SELECT * FROM LeagueRosterEntries WHERE EntryId = ?').get(result.lastInsertRowid);
    })();
    if (!entry) return res.status(404).json({ error: 'Group not found in active league' });
    return res.status(201).json({ entry });
  } catch (err) {
    if (err.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: 'That team name is already in this group' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Failed to add team' });
  }
});

router.patch('/admin/leagueRosterEntries/:entryId', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  const entryId = Number(req.params.entryId);
  const displayName = String(req.body?.displayName || '').trim();
  if (!leagueId) return res.status(400).json({ error: 'No active league' });
  if (!Number.isSafeInteger(entryId) || entryId <= 0 || !displayName || displayName.length > 60) {
    return res.status(400).json({ error: 'Enter a team name of 1-60 characters' });
  }
  try {
    const result = db.db.prepare(`UPDATE LeagueRosterEntries SET DisplayName = ?
      WHERE EntryId = ? AND LeagueId = ? AND TeamId IS NULL`).run(displayName, entryId, leagueId);
    if (!result.changes) return res.status(404).json({ error: 'Unlinked team not found' });
    db.recordAdminAudit(
      'League Roster Rename', `League ${leagueId}: renamed entry ${entryId} to ${displayName}`
    );
    return res.json({ success: true });
  } catch (err) {
    if (err.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: 'That team name is already in this group' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Failed to rename team' });
  }
});

router.delete('/admin/leagueRosterEntries/:entryId', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  const entryId = Number(req.params.entryId);
  if (!leagueId || !Number.isSafeInteger(entryId) || entryId <= 0) {
    return res.status(400).json({ error: 'Invalid league or team' });
  }
  const result = db.db.prepare(`DELETE FROM LeagueRosterEntries
    WHERE EntryId = ? AND LeagueId = ? AND TeamId IS NULL`).run(entryId, leagueId);
  if (!result.changes) return res.status(404).json({ error: 'Unlinked team not found' });
  db.recordAdminAudit(
    'League Roster Remove', `League ${leagueId}: removed entry ${entryId}`
  );
  return res.json({ success: true });
});

router.post('/admin/leagueRosterEntries/:entryId/link', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  const entryId = Number(req.params.entryId);
  const teamId = Number(req.body?.teamId);
  if (!leagueId || !Number.isSafeInteger(entryId) || entryId <= 0 ||
      !Number.isSafeInteger(teamId) || teamId <= 0) {
    return res.status(400).json({ error: 'Choose a valid roster entry and team ID' });
  }
  try {
    const entry = db.linkLeagueRosterEntry(leagueId, entryId, teamId);
    db.recordAdminAudit(
      'League Roster Link', `League ${leagueId}: linked entry ${entryId} to team ${teamId}`
    );
    return res.json({ success: true, entryId: entry.EntryId, teamId });
  } catch (err) {
    return res.status(409).json({ error: err.message });
  }
});

router.post('/admin/leagueTeam', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  if (req.body?.entryId != null) {
    if (!leagueId) return res.status(400).json({ error: 'No active league' });
    const entryId = Number(req.body.entryId);
    if (!Number.isSafeInteger(entryId) || entryId <= 0) return res.status(400).json({ error: 'Invalid team entry' });
    try {
      db.adminSaveRegisteredTeam(leagueId, { entryId,
        teamId: req.body.teamId == null || req.body.teamId === '' ? null : Number(req.body.teamId),
        teamName: String(req.body.teamName || '').trim(), groupId: Number(req.body.groupId) });
      return res.json({ success: true });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      if (err.code?.startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ error: 'That team name or ID is already assigned' });
      console.error(err);
      return res.status(500).json({ error: 'Failed to save team' });
    }
  }
  const teamId = Number(req.body?.teamId);
  const originalTeamId = req.body?.originalTeamId == null
    ? teamId : Number(req.body.originalTeamId);
  const groupId = req.body?.groupId === null || req.body?.groupId === ''
    ? null : Number(req.body?.groupId);
  const teamName = String(req.body?.teamName || '').trim();
  if (!leagueId) return res.status(400).json({ error: 'No active league' });
  if (!Number.isSafeInteger(teamId) || teamId <= 0 ||
      !Number.isSafeInteger(originalTeamId) || originalTeamId <= 0 ||
      !teamName || teamName.length > 60 ||
      (groupId !== null && (!Number.isSafeInteger(groupId) || groupId <= 0))) {
    return res.status(400).json({ error: 'Invalid team name or group' });
  }
  if (!db.adminCurrentTeams().some((team) => team.TeamId === originalTeamId)) {
    return res.status(404).json({ error: 'Team is not in the active league' });
  }
  if (groupId !== null && !db.queryDatabase(
    'SELECT 1 FROM GroupNames WHERE LeagueId = ? AND GroupId = ?', [leagueId, groupId]
  ).length) return res.status(400).json({ error: 'Group is not in the active league' });

  try {
    db.adminSaveLeagueTeam(leagueId, originalTeamId, teamId, teamName, groupId);
    return res.json({ success: true });
  } catch (err) {
    if (err.status === 409 || err.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: err.message });
    }
    console.error(err);
    return res.status(500).json({ error: 'Failed to save team' });
  }
});

router.get('/admin/groupMatrix/:groupId', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  const groupId = Number(req.params.groupId);
  if (!leagueId || !Number.isSafeInteger(groupId) || groupId <= 0) {
    return res.status(400).json({ error: 'Invalid league or group' });
  }
  if (!db.queryDatabase('SELECT 1 FROM GroupNames WHERE LeagueId = ? AND GroupId = ?',
    [leagueId, groupId]).length) return res.status(404).json({ error: 'Group not found' });
  return res.json(db.getLeagueGroupResults(leagueId, groupId));
});

router.post('/admin/groupResult', checkAdmin, (req, res) => {
  const leagueId = db.getActiveLeague()?.[0]?.LeagueId;
  const groupId = Number(req.body?.groupId);
  const teamA = Number(req.body?.teamA);
  const teamB = Number(req.body?.teamB);
  const winsA = Number(req.body?.winsA);
  const winsB = Number(req.body?.winsB);
  const clear = req.body?.clear === true;
  if (!leagueId || ![groupId, teamA, teamB].every((value) => Number.isSafeInteger(value) && value > 0) ||
      teamA === teamB || (!clear && (![winsA, winsB].every((value) => Number.isSafeInteger(value) && value >= 0)))) {
    return res.status(400).json({ error: 'Invalid teams or score' });
  }
  const members = db.queryDatabase(
    'SELECT TeamId FROM LeagueGroups WHERE LeagueId = ? AND GroupId = ? AND TeamId IN (?, ?)',
    [leagueId, groupId, teamA, teamB]
  );
  if (members.length !== 2) return res.status(400).json({ error: 'Both teams must be in this group' });
  const low = Math.min(teamA, teamB);
  const high = Math.max(teamA, teamB);
  try {
    const currentPair = db.getLeagueGroupResults(leagueId, groupId).pairs
      .find((pair) => pair.TeamA === low && pair.TeamB === high);
    db.db.transaction(() => {
      if (clear) {
        db.db.prepare(`DELETE FROM GroupResultOverrides
          WHERE LeagueId = ? AND GroupId = ? AND TeamA = ? AND TeamB = ?`
        ).run(leagueId, groupId, low, high);
      } else {
        db.db.prepare(`INSERT INTO GroupResultOverrides
          (LeagueId, GroupId, TeamA, TeamB, WinsA, WinsB, BaseWinsA, BaseWinsB)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(LeagueId, GroupId, TeamA, TeamB)
          DO UPDATE SET WinsA = excluded.WinsA, WinsB = excluded.WinsB,
                        BaseWinsA = excluded.BaseWinsA, BaseWinsB = excluded.BaseWinsB`
        ).run(leagueId, groupId, low, high,
          teamA === low ? winsA : winsB, teamA === low ? winsB : winsA,
          currentPair.ActualWinsA, currentPair.ActualWinsB);
      }
      db.rebuildLeagueGroupStandings(leagueId);
      db.recordAdminAudit(
        'Group Result Edit',
        `League ${leagueId}, group ${groupId}: ${low} vs ${high} ${clear ? 'restored from games' : `${teamA}:${winsA}, ${teamB}:${winsB}`}`
      );
    })();
    return res.json({ success: true, group: db.getLeagueGroupResults(leagueId, groupId) });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to save group result' });
  }
});

router.get('/admin/currentLeagueTeamMatches/:teamId', (req, res) => {
  try {
    const { teamId } = req.params;

    const result = db.adminCurrentTeamMatches(teamId);

      res.json({ result });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/admin/teamStandings/:teamId', (req, res) => {
  try {
    const { teamId } = req.params;

    const result = db.adminCurrentTeamStandings(teamId);

      res.json({ result });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/admin/teamGroup/:teamId', (req, res) => {
  try {
    const teamId = Number(req.params.teamId);

    if (!Number.isFinite(teamId)) {
      return res.status(400).json({ error: 'Invalid team id' });
    }

    const result = db.queryDatabase(
      `
      SELECT lg.TeamId, lg.GroupId
      FROM LeagueGroups lg
      JOIN LeagueInfo li ON li.LeagueId = lg.LeagueId
      WHERE li.Active = 1
      AND lg.TeamId = ?
      LIMIT 1
      `,
      [teamId]
    );

    res.json({ result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/admin/upsertTeamGroup', checkAdmin, (req, res) => {
  try {
    const teamId = Number(req.body.teamId);
    const groupId = Number(req.body.groupId);

    if (!Number.isSafeInteger(teamId) || teamId <= 0 || !Number.isSafeInteger(groupId) || groupId <= 0) {
      return res.status(400).json({ error: 'Invalid team/group id' });
    }

    const activeLeague = db.getActiveLeague();
    const leagueId = activeLeague?.[0]?.LeagueId;

    if (!leagueId) {
      return res.status(400).json({ error: 'No active league found' });
    }
    if (!db.queryDatabase('SELECT 1 FROM GroupNames WHERE LeagueId = ? AND GroupId = ?',
      [leagueId, groupId]).length) {
      return res.status(400).json({ error: 'Group is not in the active league' });
    }

    const existing = db.queryDatabase(
      `
      SELECT TeamId, GroupId
      FROM LeagueGroups
      WHERE LeagueId = ?
      AND TeamId = ?
      LIMIT 1
      `,
      [leagueId, teamId]
    );

    if (existing.length > 0) {
      db.db.prepare(
        `
        UPDATE LeagueGroups
        SET GroupId = ?
        WHERE LeagueId = ?
        AND TeamId = ?
        `
      ).run(groupId, leagueId, teamId);
    } else {
      db.db.prepare(
        `
        INSERT INTO LeagueGroups (LeagueId, TeamId, GroupId)
        VALUES (?, ?, ?)
        `
      ).run(leagueId, teamId, groupId);
    }

    if (existing[0]?.GroupId !== groupId) {
      if (existing.length > 0) {
        db.db.prepare(`DELETE FROM GroupResultOverrides
          WHERE LeagueId = ? AND GroupId = ? AND (TeamA = ? OR TeamB = ?)`
        ).run(leagueId, existing[0].GroupId, teamId, teamId);
      }
      db.rebuildLeagueGroupStandings(leagueId);
    }

    res.json({ success: true, inserted: existing.length === 0 });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/admin/groupName/:groupId', (req, res) => {
  try {
    const groupId = Number(req.params.groupId);

    if (!Number.isFinite(groupId)) {
      return res.status(400).json({ error: 'Invalid group id' });
    }

    const result = db.queryDatabase(
      `
      SELECT gn.GroupId, gn.GroupName
      FROM GroupNames gn
      JOIN LeagueInfo li ON li.LeagueId = gn.LeagueId
      WHERE li.Active = 1
      AND gn.GroupId = ?
      LIMIT 1
      `,
      [groupId]
    );

    res.json({ result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/admin/upsertGroupName', checkAdmin, (req, res) => {
  try {
    const groupId = Number(req.body.groupId);
    const groupName = (req.body.groupName || '').trim();

    if (!Number.isSafeInteger(groupId) || groupId <= 0) {
      return res.status(400).json({ error: 'Invalid group id' });
    }

    if (!groupName || groupName.length > 60) {
      return res.status(400).json({ error: 'Group name must be between 1 and 60 characters' });
    }

    const activeLeague = db.getActiveLeague();
    const leagueId = activeLeague?.[0]?.LeagueId;

    if (!leagueId) {
      return res.status(400).json({ error: 'No active league found' });
    }

    const existing = db.queryDatabase(
      `
      SELECT GroupId
      FROM GroupNames
      WHERE LeagueId = ?
      AND GroupId = ?
      LIMIT 1
      `,
      [leagueId, groupId]
    );

    if (existing.length > 0) {
      db.db.prepare(
        `
        UPDATE GroupNames
        SET GroupName = ?
        WHERE LeagueId = ?
        AND GroupId = ?
        `
      ).run(groupName, leagueId, groupId);
    } else {
      db.db.prepare(
        `
        INSERT INTO GroupNames (LeagueId, GroupId, GroupName)
        VALUES (?, ?, ?)
        `
      ).run(leagueId, groupId, groupName);
    }

    res.json({ success: true, inserted: existing.length === 0 });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/admin/updateTeamStandings', checkAdmin, (req, res) => {
  return res.status(410).json({ error: 'Edit the group head-to-head matrix to update standings.' });
});

router.delete('/admin/deleteMatch', (req, res) => {
  try {
      const matchId = positiveInteger(req.body.matchId);
      if(!matchId)return res.status(400).json({error:'Enter a valid match ID'});
      if(req.body.leagueId!==undefined){
        const leagueId=positiveInteger(req.body.leagueId);
        if(!leagueId)return res.status(400).json({error:'Invalid season'});
        if(!db.queryDatabase('SELECT 1 FROM MatchLeague WHERE MatchId=? AND LeagueId=?',[matchId,leagueId]).length){
          return res.status(404).json({error:'Match is not in the selected season'});
        }
      }

      const result = db.adminDeleteMatch(matchId);
      
      if (!result.success) {

        return res.status(400).json({ error: result.message });
      }
      res.json({ success:true });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Internal server error' });
    }
});

router.post("/admin/activateTiebreakers", (req, res) => {

  const activeLeague = db.getActiveLeague();
  if (!activeLeague.length) return res.json({ success: false, error: "No active league" });
  const unlinkedCount = db.getUnlinkedRosterCount(activeLeague[0].LeagueId);
  if (unlinkedCount) return res.json({
    success: false, error: `${unlinkedCount} team names still need TeamIds`,
  });

  const last = db.getLastMatchForActiveLeague();
  if (!last?.length) return res.json({ success: false, error: "No matches found" });

  const rules = db.getLeagueRules(activeLeague[0].LeagueId) || DEFAULT_LEAGUE_RULES;
  if (!Boolean(Number(rules.HasTiebreaker))) {
    return res.json({ success: false, error: "Tiebreakers are disabled for this league" });
  }

  const existing = db.getLeagueStageBoundaries(activeLeague[0].LeagueId);

  // Case 1: No record — create new one
  if (existing.length === 0) {
    db.insertNewLeagueStageBoundaries(activeLeague[0].LeagueId, last[0].MatchId, null);

    db.setSeeding();

    return res.json({ 
      success: true, 
      created: true
     });
  }
  else{
    // Case 2: Record exists — not allowed if GroupEndMatchId already set
    return res.json({ success: false, error: "Group stage already closed" });
  }
});

router.post("/admin/activatePlayoffs", (req, res) => {
  const activeLeague = db.getActiveLeague();
  if (!activeLeague.length) return res.json({ success: false, error: "No active league" });
  const unlinkedCount = db.getUnlinkedRosterCount(activeLeague[0].LeagueId);
  if (unlinkedCount) return res.json({
    success: false, error: `${unlinkedCount} team names still need TeamIds`,
  });

  const last = db.getLastMatchForActiveLeague();
  if (!last?.length) return res.json({ success: false, error: "No matches found" });

  const existing = db.getLeagueStageBoundaries(activeLeague[0].LeagueId);

  if (existing.length && existing[0].TieBreakerEndMatchId != null) {
    return res.json({ success: false, error: "Playoffs have already started" });
  }

  // Case 1: No record — create both fields set
  if (existing.length === 0) {
    db.insertNewLeagueStageBoundaries(activeLeague[0].LeagueId, last[0].MatchId, last[0].MatchId);
    db.setSeeding();
    return res.json({ 
      success: true, 
      created: true
    });
  }

  // Case 2: Set only TieBreakerEndMatchId
  db.updateLeagueStageBoundariesTieBreaker(last[0].MatchId, activeLeague[0].LeagueId);

  return res.json({ success: true });
});

router.post("/admin/endSeason", (req, res) => {
  const season = db.seasons.current();
  const championTeamId = positiveInteger(req.body?.championTeamId);
  if (!season || season.Status !== 'active') return res.status(409).json({ error: 'No active league' });
  if (!championTeamId) return res.status(400).json({ error: 'Select the champion before ending the league' });
  try { return res.json({ success: true, season: db.seasons.end(season.SeasonId, championTeamId) }); }
  catch (error) { return res.status(error.status || 500).json({ error: error.message }); }
});

router.get('/leagueStage', (req, res) => {
  try {
    const leagueId = req.query.leagueId || resolveActiveLeague();

    if (!leagueId) {
      return res.json({
        exists: false,
        stageInfo: {
          GroupEndMatchId: null,
          TieBreakerEndMatchId: null
        }
      });
    }

    const row = db.getLeagueStageBoundaries(leagueId);

    if (row.length === 0) {
      return res.json({
        exists: false,
        leagueId: Number(leagueId),
        stageInfo: {
          LeagueId: Number(leagueId),
          GroupEndMatchId: null,
          TieBreakerEndMatchId: null
        }
      });
    }
    return res.json({
      exists: true,
      ...row
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to load league stage" });
  }
});


router.get('/tiebreakerInfo', async (req, res) => {
  try {
    res.set('Cache-Control','no-store');
    const leagueId = req.query.leagueId || resolveActiveLeague();

    if (!leagueId) {
      return res.json({
        success: true,
        groups: [],
        tiebreakerTeams: [],
        upperBracketTeams: [],
        lowerBracketTeams: [],
        eliminatedTeams: [],
      });
    }

    const saved=readQualificationStage(db.db,leagueId);
    if(saved) {
      const boundary=db.getLeagueStageBoundaries(leagueId)?.[0];
      const matches=boundary?readQualificationMatches(db.db,leagueId,boundary):[];
      return res.json(qualificationStageResponse(saved,matches,readTiebreakerOverrides(db.db,leagueId)));
    }
    const groups = await db.getLeagueLeaderboard(leagueId);

    const groupsWithTeams = await Promise.all(
      groups.map(async (group, groupIndex) => {
        const groupTeams = await db.getGroupStats(group);

        // Ensure teams are sorted correctly
        groupTeams.sort((a, b) => {
          // Sort by Wins DESC
          if (b.Wins !== a.Wins) return b.Wins - a.Wins;
          // Then by Neustadtl DESC (if available)
          return b.Neustadtl - a.Neustadtl;

        });

        // ---- BUCKET LOGIC ----
        const rules = db.getLeagueRules(leagueId) || DEFAULT_LEAGUE_RULES;
        const classified = classifyStandings(groupTeams, rules, groupIndex+1);
        const upper = classified.filter((team) => team.Qualification === 'upper');
        const tiebreaker = classified.filter((team) => team.Qualification === 'tiebreaker');
        const lower = classified.filter((team) => team.Qualification === 'lower');
        const eliminated = classified.filter((team) => team.Qualification === 'eliminated');

        return {
          ...group,
          groupTeams: classified,
          upperBracket: upper,
          tiebreakerTeams: tiebreaker,
          lowerBracket: lower,
          eliminatedTeams: eliminated,
        };
      })
    );

    // Aggregate tiebreakers (3 teams across all groups)
    const allTiebreakerTeams = groupsWithTeams.flatMap(
      (g) => g.tiebreakerTeams
    );

    const allUpperBracketTeams = groupsWithTeams.flatMap(
      (g) => g.upperBracket
    );

    const allLowerBracketTeams = groupsWithTeams.flatMap(
      (g) => g.lowerBracket
    );

    const allEliminatedTeams = groupsWithTeams.flatMap(
      (g) => g.eliminatedTeams
    );


    return res.json({
      success: true,
      groups: groupsWithTeams,
      tiebreakerTeams: allTiebreakerTeams,
      tiebreakerPools: qualificationPools(allTiebreakerTeams,db.getLeagueRules(leagueId)||DEFAULT_LEAGUE_RULES),
      upperBracketTeams: allUpperBracketTeams,
      lowerBracketTeams: allLowerBracketTeams,
      eliminatedTeams: allEliminatedTeams,
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to load league stage" });
  }
});


router.get('/tiebreakerMatches', (req, res) => {
  try{

    const leagueId = req.query.leagueId || resolveActiveLeague();

    if (!leagueId) {
      return res.json([]);
    }

    const boundaries = db.getLeagueStageBoundaries(leagueId);

    if (!boundaries || !boundaries[0].GroupEndMatchId) {
      // No tiebreaker stage started yet
      return res.json([]);
    }

    const groupEndMatchId = boundaries[0].GroupEndMatchId;
    const tieBreakerEndMatchId = boundaries[0].TieBreakerEndMatchId ?? 9999999999999;



    const matches = db.getTieBreakerMatches(leagueId,groupEndMatchId,tieBreakerEndMatchId);


    if(matches.length === 0)
      return res.json([]);

    const h2h = {};

    for (const m of matches) {
      const key = `${m.TeamA}-${m.TeamB}`;
      if (!h2h[key]) {
        h2h[key] = {
          TeamA: m.TeamA,
          TeamAName: m.TeamAName,
          TeamB: m.TeamB,
          TeamBName: m.TeamBName,
          WinsA: 0,
          WinsB: 0
        };
      }

      if (m.WinnerId == m.TeamA) h2h[key].WinsA++;
      else if (m.WinnerId == m.TeamB) h2h[key].WinsB++;
    }

    return res.json(Object.values(h2h));

  }
  catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Failed to load tiebreaker matches" });
  }
});

router.use(createPlayoffRouter({db:db.db,activeLeague:()=>db.getActiveLeague()?.[0]?.LeagueId,
  publicLeague:resolveActiveLeague,audit:(type,message)=>db.recordAdminAudit(type,message)}));

router.get('/logout', logoutHandler);

router.post('/user/request', (req, res) => {
  if (!req.isAuthenticated?.() || !req.user) {
    return res.status(401).json({ error: 'Not logged in' });
  }
  try {
      const userId = resolveAccountIdFromSteamId(req.user.id);
      const message = String(req.body?.requestText ?? '').trim();
      if (!message) return res.status(400).json({ error: 'Enter a request' });

      const result = db.insertRequest(userId,message);
      
      if (!result.success) {

        return res.status(400).json({ error: result.message });
      }
      res.json({ success:true });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/search', async (req, res) => {
  const { query } = req.query;

  try{
    const searchRes = await db.search(query); 

    res.json(searchRes);
  } catch (err) {
    console.error("Search error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get('/leagueData', async (req, res) => {
  try {
    const leagues = await db.getLeagueInfo();

    res.json(leagues);
  } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Failed to fetch leagues' });
    }
});




router.get('/matches/recentMatches', async (req, res) => {
  try {
    // Assuming db has a method to get matches sorted by date descending, limit 10
    const recentMatches = await db.getRecentMatches(10); 

    const matchesWithPlayers = await Promise.all(
      recentMatches.map(async (match) => {
        const players = await db.getMatchPlayerInformation(match.MatchId);
        return {
          ...match,
          players, 
        };
      })
    );

    res.json(matchesWithPlayers);
  } catch (err) {
    console.error('Failed to fetch recent matches', err);
    res.status(500).json({ error: 'Failed to fetch recent matches' });
  }
});

router.get('/matches/:matchId/players', async (req, res) => {
  const { matchId } = req.params;

  try {
    const matchPlayers = await db.getMatchPlayerInformation(matchId);
    if (!matchPlayers) return res.status(404).json({ error: 'Match Player not found' });

    res.json(matchPlayers);
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/matches/:matchId/draft', (req, res) => {
  const matchId = positiveInteger(req.params.matchId);
  if (!matchId) return res.status(400).json({ error: 'Invalid match ID' });
  try {
    return res.json(db.getMatchPickBanInformation(matchId));
  } catch (err) {
    return res.status(500).json({ error: 'Could not load match draft' });
  }
});

router.get('/matches', async (req, res) => {
  const { leagueId } = req.query;

  try {
    // Assuming db has a method to get matches sorted by date descending, limit 10
    const matches = await db.getAllMatches(leagueId); 

    if (!matches) return res.status(404).json({ error: 'Matches not found' });

    const matchesWithPlayers = await Promise.all(
      matches.map(async (match) => {
        const players = await db.getMatchPlayerInformation(match.MatchId);
        return {
          ...match,
          players, 
        };
      })
    );

    res.json(matchesWithPlayers);

  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch matches' });
  }
});

router.get('/matches/:matchId', async (req, res) => {
  const { matchId } = req.params;

  try {
    const match = await db.getMatch(matchId);
    if (!match.length) return res.status(404).json({ error: 'Match not found' });
    const matchPlayers = await db.getMatchPlayerInformation(matchId);
    const matchPicksBans = await db.getMatchPickBanInformation(matchId);

    const teamSeasonRad = await db.getTeamSeasonStats(match[0].rad_team_id,match[0].LeagueId);
    const teamSeasonDire = await db.getTeamSeasonStats(match[0].dire_team_id,match[0].LeagueId);

    if (!matchPlayers) return res.status(404).json({ error: 'Match Player not found' });
    
    res.json({
      importStatus:matchImportStatus(db.db,Number(matchId)),
      match,
      matchPlayers,
      matchPicksBans,
      teamSeasonDire,
      teamSeasonRad
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/series/:seriesId', async (req, res) => {
  const { seriesId } = req.params;

  try {
    const series = await db.getSeriesInfo(seriesId);
    const seriesMatches = await db.getSeriesMatches(seriesId);

     const seriesMatchesWithData = await Promise.all(
      seriesMatches.map(async (match) => {
        const matchInfo = await db.getMatch(match.MatchId);
        const matchPlayers = await db.getMatchPlayerInformation(match.MatchId);
        const matchPicksBans = await db.getMatchPickBanInformation(match.MatchId);
        return {
          ...match,
          matchInfo, 
          matchPlayers,
          matchPicksBans
        };
      })
    );

    
    res.json({
      series,
      lifecycle:trackedSeriesStatus(db.db,Number(seriesId)),
      seriesMatchesWithData
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/players', async (req, res) => {
  const { leagueId } = req.query;

  try {
    const player = req.query.cards==='1'
      ? db.playerAwards.withChampionships(playerCards(db.db,leagueId))
      : await db.getAllPlayers(leagueId);
    if (!player) return res.status(404).json({ error: 'Player not found' });

    res.json(player);
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/h2h/:p1Id/:p2Id', async (req, res) => {
    const { p1Id, p2Id } = req.params;

    try {
        const p1Raw = await db.getPlayerStats(p1Id); // Using your new return format
        const p2Raw = await db.getPlayerStats(p2Id);
        const matches = await db.getHeadToHeadMatches(p1Id, p2Id);


        const formatStats = (raw) => {
            if (!raw) return { name: "N/A", winrate: 0, kda: 0, gpm: 0, cs: 0, recent: [] };
            
            // Calculate KDA (prevent division by zero)
            const kda = raw.avg_deaths > 0 
                ? ((raw.avg_kills + raw.avg_assists) / raw.avg_deaths).toFixed(2)
                : (raw.avg_kills + raw.avg_assists).toFixed(2);

            return {
                name: raw.PlayerName,
                winrate: raw.games_played > 0 ? Math.round((raw.wins / raw.games_played) * 100) : 0,
                kda: kda,
                gpm: Math.round(raw.avg_gpm || 0),
                cs: Math.round(raw.avg_cs || 0),
                recent: [] // Add your form logic here if available
            };
        };

        res.json({
            p1: formatStats(p1Raw),
            p2: formatStats(p2Raw),
            history: {
                matches: matches || [],
                p1Wins: matches.filter(m => m.P1Won === 1).length,
                p2Wins: matches.filter(m => m.P1Won === 0).length
            }
        });
    } catch (err) {
        res.status(500).send(err.message);
    }
});

router.get('/player/:accountId/teammates', (req, res) => {
  const playerId = positiveInteger(req.params.accountId);
  const leagueId = req.query.leagueId === undefined || req.query.leagueId === 'all'
    ? 'all' : positiveInteger(req.query.leagueId);
  if (!playerId || !leagueId) return res.status(400).json({ error: 'Invalid player or league ID' });
  try {
    return res.json({ teammates: db.getPlayerTeammates(playerId, leagueId) });
  } catch (error) {
    return res.status(500).json({ error: 'Could not load teammates' });
  }
});

router.get('/player/:accountId', async (req, res) => {
  const { accountId } = req.params;
  try {
    const playerStats = await db.getPlayerByAccountId(accountId);
    const playerHeroStats = await db.getPlayerHeroesByAccountId(accountId);
    const playerTeamStats = await db.getPlayerDetails(accountId, null);
    const currentLeague = await db.getCurrentLeague()
    const currentLeagueId = currentLeague[0]
    if (!playerStats || !playerHeroStats || !playerTeamStats) return res.status(404).json({ error: 'Player Data not found' });

    res.json({
      playerStats,
      playerHeroStats,
      playerTeamStats,
      placements: playerPlacements(db.db, accountId),
      ...currentLeagueId
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/playerDashboard/:accountId', async (req, res) => {
  const { accountId } = req.params;
  if (!/^[1-9]\d*$/.test(accountId) || !Number.isSafeInteger(Number(accountId))) return res.status(400).json({ error: 'Invalid player account' });
  try {
    res.set('Cache-Control', 'no-store');
    res.json(db.getPlayerDashboard(Number(accountId)));
    } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/players/:playerId/details', async (req, res) => {
  const { playerId } = req.params;
  const { leagueId } = req.query;

  try {
    const player = req.query.view==='teams' && leagueId && leagueId!=='all'
      ? playerSeasonTeams(db.db,playerId,leagueId)
      : await db.getPlayerDetails(playerId,leagueId);

    if (!player) return res.status(404).json({ error: 'Player not found' });

    res.json(player);
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});


router.get('/hero/:heroId', async (req, res) => {
  const { heroId } = req.params;

  try {
    const hero = await db.getHeroById(heroId);
    const heroPlayerStats = await db.getHeroesPlayerByHeroId(heroId)
    const heroTeamStats = await db.getHeroesTeamByHeroId(heroId)
    const leagueHeroStats = await db.getHeroesLeagueByHeroId(heroId)
    if (!hero) return res.status(404).json({ error: 'Hero not found' });

    res.json({
      hero,
      heroPlayerStats,
      heroTeamStats,
      leagueHeroStats
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/heroes', async (req, res) => {
  try {
    const hero = await db.getHeroes();


    if (!hero) return res.status(404).json({ error: 'Hero not found' });

    res.json(
      hero
    );
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/teams', async (req, res) => {
  const { leagueId } = req.query;


  try {
    const teams = req.query.cards==='1' ? withTeamLogos(teamCards(db.db,leagueId)) : await db.getAllTeams(leagueId);

    if (!teams) return res.status(404).json({ error: 'Team not found' });
    
    res.json({
      teams
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/activeTeams', async (req, res) => {
  try {
    const teams = await db.getActiveTeams();

    if (!teams) return res.status(404).json({ error: 'Teams not found' });
    
    res.json({
      teams
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/matchEdit/:matchId', async (req, res) => {
  const { matchId } = req.params;
  const leagueId=req.query.leagueId===undefined?null:positiveInteger(req.query.leagueId);
  if(!positiveInteger(matchId)||(req.query.leagueId!==undefined&&!leagueId))return res.status(400).json({error:'Invalid match or season'});
  try {
    const matchTeams = await db.getTeamsMatchEdit(matchId,leagueId);

    if (!matchTeams?.length) return res.status(404).json({ error: leagueId?'Match is not in the selected season':'Match not found' });
    
    res.json({
      matchId:Number(matchId),league:{LeagueId:matchTeams[0].LeagueId,LeagueName:matchTeams[0].LeagueName},
      playedAt:matchTeams[0].DatePlayed,seriesId:matchTeams[0].LinkedSeriesId,
      team1: { TeamId: matchTeams[0].TeamRad, TeamName:  matchTeams[0].RadTeamName },
      team2: { TeamId:  matchTeams[0].TeamDire, TeamName:  matchTeams[0].DireTeamName },
      winner: { TeamId:  matchTeams[0].WinnerId, TeamName:  matchTeams[0].WinnerTeamName }
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/teamRosters/:teamSubmissionId', (req, res) => {
  const teamSubmissionId = positiveInteger(req.params.teamSubmissionId);
  if (!teamSubmissionId) return res.status(400).json({ error: 'Invalid team' });
  try {
    const roster = db.seasons.rosters.forSubmission(teamSubmissionId);
    if (!roster) return res.status(404).json({ error: 'Finalized roster not found' });
    return res.json({ roster });
  } catch (error) {
    return res.status(500).json({ error: 'Could not load roster' });
  }
});

router.get('/teamRosters/:teamSubmissionId/history', (req, res) => {
  const teamSubmissionId = positiveInteger(req.params.teamSubmissionId);
  const leagueId = req.query.leagueId === undefined || req.query.leagueId === 'all'
    ? 'all' : positiveInteger(req.query.leagueId);
  if (!teamSubmissionId || !leagueId) return res.status(400).json({ error: 'Invalid team or league' });
  try {
    const roster = db.seasons.rosters.forSubmission(teamSubmissionId);
    if (!roster) return res.status(404).json({ error: 'Finalized roster not found' });
    const history = roster.TeamId ? db.seasons.rosters.historyForTeam(roster.TeamId, leagueId)
      : leagueId === 'all' || leagueId === roster.LeagueId ? [roster] : [];
    return res.json({ history });
  } catch (error) {
    return res.status(500).json({ error: 'Could not load roster history' });
  }
});

router.get('/teams/:teamId/rosterHistory', (req, res) => {
  const teamId = positiveInteger(req.params.teamId);
  const leagueId = req.query.leagueId === undefined || req.query.leagueId === 'all'
    ? 'all' : positiveInteger(req.query.leagueId);
  if (!teamId || !leagueId) return res.status(400).json({ error: 'Invalid team or league' });
  try {
    return res.json({ history: db.seasons.rosters.historyForTeam(teamId, leagueId) });
  } catch (error) {
    return res.status(500).json({ error: 'Could not load roster history' });
  }
});

router.get('/teams/:teamId', async (req, res) => {
  const { teamId } = req.params;
  const { leagueId } = req.query;


  try {
    const teamName = await db.getTeamInfo(teamId);
    const teamMatches = await db.getTeamRecentMatches(teamId, leagueId);
    const teamSeries = await Promise.all(db.getTeamSeries(teamId, leagueId).map(async series => ({
      ...series, seriesMatches: await db.getSeriesMatches(series.SeriesId),
    })));
    const teamLeagues = await db.getLeaguesByTeam(teamId);
    const teamHeroes = await db.getTeamHeroData(teamId, leagueId);

    if (!teamMatches) return res.status(404).json({ error: 'Team not found' });
    const roster = db.seasons.rosters.forTeam(Number(teamId), leagueId || 'all');
    
    res.json({
      teamName,
      logoId: teamLogoId(teamId),
      teamMatches,
      teamSeries,
      teamLeagues,
      teamHeroes,
      roster,
      latestLineup: roster ? null : db.seasons.rosters.latestMatchLineup(Number(teamId), leagueId || 'all')
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});


router.get('/teams/:teamId/drafts', async (req, res) => {
  const { teamId } = req.params;
  const { leagueId } = req.query;

  try {
    const draftRows = await db.getTeamDraftRows(teamId, leagueId);
    const statRows = await db.getTeamDraftHeroStats(teamId, leagueId);
    const matchMap = new Map();

    draftRows.forEach((row) => {
      if (!matchMap.has(row.MatchId)) {
        matchMap.set(row.MatchId, {
          MatchId: row.MatchId,
          DatePlayed: row.DatePlayed,
          LeagueId: row.LeagueId,
          LeagueName: row.LeagueName,
          WinnerId: row.WinnerId,
          SelectedTeamWon: row.SelectedTeamWon,
          selectedTeam: {
            TeamId: Number(teamId),
            TeamName: Number(row.SelectedTeamSide) === 0 ? row.RadiantTeamName : row.DireTeamName,
            Side: Number(row.SelectedTeamSide) === 0 ? 'Radiant' : 'Dire',
            picks: [],
            bans: [],
          },
          enemyTeam: {
            TeamId: row.EnemyTeamId,
            TeamName: row.EnemyTeamName,
            Side: Number(row.SelectedTeamSide) === 0 ? 'Dire' : 'Radiant',
            picks: [],
            bans: [],
          },
        });
      }

      if (!row.HeroId) return;

      const match = matchMap.get(row.MatchId);
      const target =
        Number(row.DraftSide) === Number(row.SelectedTeamSide)
          ? match.selectedTeam
          : match.enemyTeam;
      const list = Number(row.IsPick) === 1 ? target.picks : target.bans;

      list.push({
        HeroId: row.HeroId,
        HeroName: row.HeroName,
        OrderNum: row.OrderNum,
      });
    });

    const sortDraftList = (list) =>
      list.sort((a, b) => Number(a.OrderNum || 0) - Number(b.OrderNum || 0));

    const matches = [...matchMap.values()].map((match) => ({
      ...match,
      selectedTeam: {
        ...match.selectedTeam,
        picks: sortDraftList(match.selectedTeam.picks),
        bans: sortDraftList(match.selectedTeam.bans),
      },
      enemyTeam: {
        ...match.enemyTeam,
        picks: sortDraftList(match.enemyTeam.picks),
        bans: sortDraftList(match.enemyTeam.bans),
      },
    }));

    res.json({
      matches,
      topPicks: statRows.filter((row) => Number(row.IsPick) === 1),
      topBans: statRows.filter((row) => Number(row.IsPick) === 0),
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});



router.get('/teams/:teamId/players', async (req, res) => {
  const { teamId } = req.params;
  const { leagueId } = req.query;

  try {
    const teamPlayerStats = await db.getTeamPlayerStats(teamId,leagueId);
    const appearances = new Map(db.seasons.rosters.appearances(Number(teamId), leagueId || 'all')
      .map(player => [player.PlayerId, player]));

    if (!teamPlayerStats) return res.status(404).json({ error: 'Players not found' });

    const heroesWithPlayers = await Promise.all(
      teamPlayerStats.map(async (player) => {
        const heroes = await db.getPlayerHeroHighlights(player.PlayerId, leagueId);
        return {
          ...player,
          ...(appearances.get(player.PlayerId) || { RosterGames: 0, StandInGames: 0, UnclassifiedGames: 0 }),
          heroes, 
        };
      })
    );

    if (req.query.view === 'roster') {
      const roster = db.seasons.rosters.forTeam(Number(teamId), leagueId || 'all');
      return res.json({ roster, players: heroesWithPlayers });
    }
    res.json(heroesWithPlayers);

  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/leagues', async (req, res) => {

  try {
    const leagues = await db.getLeagues();

    if (!leagues) return res.status(404).json({ error: 'Leagues not found' });

    res.json(req.query.cards === '1' ? seasonCards(db.db, leagues) : leagues);

  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/leagues/:leagueId/teamRosters', (req, res) => {
  const leagueId = positiveInteger(req.params.leagueId);
  if (!leagueId) return res.status(400).json({ error: 'Invalid league' });
  try {
    const result = db.db.transaction(() => {
      if (!db.getLeagueData(leagueId).length) return null;
      return db.seasons.rosters.forLeague(leagueId, { groups: db.getLeagueSetup(leagueId), teams: db.getLeagueTeams(leagueId) });
    })();
    if (!result) return res.status(404).json({ error: 'League not found' });
    return res.json({ groups: result });
  } catch (error) {
    return res.status(500).json({ error: 'Could not load league rosters' });
  }
});

router.get('/leagues/:leagueId', async (req, res) => {
  const { leagueId } = req.params;

  try {
    const league = await db.getLeagueData(leagueId);
    if (!league.length) return res.status(404).json({ error: 'League Data not found' });
    const players = await db.getLeaguePlayerData(leagueId);
    const teams = await db.getLeagueTeams(leagueId);
    const hasGroups = db.getLeagueLeaderboard(leagueId).length > 0;
    const matches = await db.getLeagueMatchesData(leagueId);
    const series = await db.getLeagueSeries(leagueId);
    const heroes = await db.getLeagueHeroData(leagueId);

    const matchesWithPlayers = await Promise.all(
      matches.map(async (match) => {
        const matchPlayers = await db.getMatchPlayerInformation(match.MatchId);
        return {
          ...match,
          matchPlayers, 
        };
      })
    );
    const heroesWithPlayers = await Promise.all(
      heroes.map(async (hero) => {
        const heroPlayers = await db.getHeroPlayerInfo(hero.HeroId, leagueId);
        return {
          ...hero,
          heroPlayers, 
        };
      })
    );

    res.json({
      league,
      hasGroups,
      teams,
      players,
      matchesWithPlayers,
      series,
      heroesWithPlayers
    });

  } catch (err) {
    console.error(`Failed to load league ${leagueId}:`, err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/homepageSeries', async (req, res) => {

  try {
    const leagueId = req.query.leagueId || resolveActiveLeague();
    if (!leagueId) return res.json([]);
    const series = await db.getLeagueSeries(leagueId);

    const seriesWithMatches = await Promise.all(
      series.map(async (series) => {
        const seriesMatches = await db.getSeriesMatches(series.SeriesId);
        return {
          ...series,
          seriesMatches, 
        };
      })
    );


    res.json(seriesWithMatches);

  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/currentLeaderboard', async (req, res) => {

  try {
    const leagueId = req.query.leagueId || resolveActiveLeague();

    if (!leagueId) {
      return res.json([]);
    }

    const groups = await db.getLeagueLeaderboard(leagueId);


    const groupsWithTeams = await Promise.all(
      groups.map(async (group, groupIndex) => {
        const groupTeams = await db.getGroupStats(group);
        const groupH2H = await db.getHeadToHeadStats(group);
        const rules = db.getLeagueRules(leagueId) || DEFAULT_LEAGUE_RULES;
        return {
          ...group,
          groupTeams: classifyStandings(groupTeams, rules, groupIndex+1),
          rules,
          groupH2H
        };
      })
    );



    if (!groupsWithTeams) return res.status(404).json({ error: 'Groups and teams not found' });

    res.json(groupsWithTeams);

  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Retired routes cannot offer stale legacy prices or account balances.
router.get(['/markets','/bettingLeaderboard','/wallet/:userId','/bets/:userId'], (req,res) =>
  res.status(410).json({ error: 'The betting format has changed. Reload Betting to use season accounts and tickets.' }));

router.post('/parlay', async (req, res) => {
    return res.status(410).json({ error: 'The betting format has changed. Reload Betting to use the new ticket slip.' });
});

export default router;
