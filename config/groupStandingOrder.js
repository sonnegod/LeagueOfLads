import {createHash} from 'node:crypto';
import {standingTeamKey, standingRecord, sameStandingRecord} from '../shared/groupStandingOrder.js';

export function ensureGroupStandingOrderSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS GroupStandingOrders (
    LeagueId INTEGER NOT NULL, GroupId INTEGER NOT NULL, OrderJson TEXT NOT NULL,
    RecordsJson TEXT NOT NULL, UpdatedAtUtc TEXT NOT NULL, PRIMARY KEY(LeagueId,GroupId)
  )`);
}

const records = teams => JSON.stringify(teams.map(team => [standingTeamKey(team), ...standingRecord(team)])
  .sort((a, b) => a[0].localeCompare(b[0])));
const fail = message => { throw Object.assign(Error(message), {status:409}); };

function orderedTeams(teams, order) {
  const byKey = new Map(teams.map(team => [standingTeamKey(team), team]));
  if (!Array.isArray(order) || order.length !== teams.length || new Set(order).size !== teams.length
    || order.some(key => !byKey.has(key))) fail('Include every team in this group exactly once.');
  const ordered = order.map(key => byKey.get(key));
  if (ordered.some((team, index) => !sameStandingRecord(team, teams[index])))
    fail('Only teams tied on wins, losses and Neustadtl can be reordered.');
  return ordered;
}

export function readGroupStandingOrder(db, leagueId, groupId, teams) {
  const saved = db.prepare('SELECT * FROM GroupStandingOrders WHERE LeagueId=? AND GroupId=?').get(leagueId, groupId);
  const currentRecords = records(teams);
  let ordered = teams, applied = false;
  if (saved?.RecordsJson === currentRecords) {
    ordered = orderedTeams(teams, JSON.parse(saved.OrderJson));
    applied = true;
  }
  // Keep the same order in consumers which sort standings again before classification.
  ordered = ordered.map((team, index) => ({...team, SortOrder:index + 1}));
  const revision = createHash('sha256').update(JSON.stringify({leagueId, groupId, records:currentRecords,
    order:ordered.map(standingTeamKey)})).digest('hex');
  return {teams:ordered, revision, applied, stale:Boolean(saved && !applied)};
}

export function saveGroupStandingOrder(db, leagueId, groupId, teams, input) {
  if (db.prepare('SELECT 1 FROM LeagueStageBoundaries WHERE LeagueId=? AND GroupEndMatchId IS NOT NULL').get(leagueId)
    || db.prepare('SELECT 1 FROM LeagueQualificationStages WHERE LeagueId=?').get(leagueId))
    fail('Group finishing order is locked after the group stage closes.');
  const current = readGroupStandingOrder(db, leagueId, groupId, teams);
  if (input.revision !== current.revision) fail('The standings changed. Refresh before saving the finishing order.');
  if (input.clear === true) db.prepare('DELETE FROM GroupStandingOrders WHERE LeagueId=? AND GroupId=?').run(leagueId, groupId);
  else {
    const ordered = orderedTeams(current.teams, input.order);
    db.prepare(`INSERT INTO GroupStandingOrders(LeagueId,GroupId,OrderJson,RecordsJson,UpdatedAtUtc) VALUES(?,?,?,?,?)
      ON CONFLICT(LeagueId,GroupId) DO UPDATE SET OrderJson=excluded.OrderJson,RecordsJson=excluded.RecordsJson,UpdatedAtUtc=excluded.UpdatedAtUtc`)
      .run(leagueId, groupId, JSON.stringify(ordered.map(standingTeamKey)), records(teams), new Date().toISOString());
  }
}
