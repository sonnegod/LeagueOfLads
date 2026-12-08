import express from 'express';
import {readGroupStandingOrder, saveGroupStandingOrder} from '../config/groupStandingOrder.js';
import {classifyStandings, normalizeLeagueRules} from '../config/leagueRules.js';

// Mounted behind admin authentication and the normal mutation refresh middleware.
export function createGroupStandingOrderRouter({db, getActiveLeague, getGroups, getRules, audit=()=>{}}) {
  const router = express.Router();
  function context(req) {
    const league = getActiveLeague();
    const groupId = Number(req.params.groupId ?? req.body?.groupId);
    const groups = league ? getGroups(league.LeagueId) : [];
    const index = groups.findIndex(group => group.GroupId === groupId);
    if (!league || index < 0) throw Object.assign(Error('Active league group not found.'), {status:404});
    if (req.body?.leagueId != null && req.body.leagueId !== league.LeagueId)
      throw Object.assign(Error('The active league changed. Refresh the standings.'), {status:409});
    return {leagueId:league.LeagueId, group:groups[index], groupNumber:index + 1};
  }
  function response({leagueId, group, groupNumber}) {
    const state = readGroupStandingOrder(db, leagueId, group.GroupId, group.teams);
    const locked = Boolean(db.prepare('SELECT 1 FROM LeagueStageBoundaries WHERE LeagueId=? AND GroupEndMatchId IS NOT NULL').get(leagueId)
      || db.prepare('SELECT 1 FROM LeagueQualificationStages WHERE LeagueId=?').get(leagueId));
    const rules = normalizeLeagueRules(getRules(leagueId) || {});
    return {...state, leagueId, groupId:group.GroupId, locked,
      teams:classifyStandings(state.teams, rules, groupNumber).map(team => ({...team,
        TiebreakerPool:rules.QualificationPlan?.tiebreakers.find(pool => pool.id === team.TiebreakerId)}))};
  }
  const route = handler => (req, res) => {
    try { res.set('Cache-Control', 'private, no-store'); handler(req, res); }
    catch (error) { res.status(error.status || 500).json({error:error.status ? error.message : 'Unable to update group finishing order.'}); }
  };
  router.get('/groupStandingOrder/:groupId', route((req, res) => res.json(response(context(req)))));
  router.post('/groupStandingOrder', route((req, res) => {
    const result = db.transaction(() => {
      const state = context(req);
      saveGroupStandingOrder(db, state.leagueId, state.group.GroupId, state.group.teams, req.body || {});
      audit('Group Finishing Order', `League ${state.leagueId}, group ${state.group.GroupId}: ${req.body.clear === true ? 'restored automatic order' : req.body.order.join(', ')}`);
      return response(context(req));
    })();
    res.json(result);
  }));
  return router;
}
