import {currentLeagueStage,stageName} from './seriesLifecycle.js';
import {hasTable} from './matchResultsSchema.js';
import {finalFormats} from '../shared/fixtureFormats.js';
import {playoffMatches,playoffResult} from '../shared/playoffBracket.js';

// Use signup IDs for scheduling, even though pools and brackets store Dota IDs.
export function scheduleDefaults(db,season) {
  const leagueId=season?.ExternalLeagueId;
  const stage=leagueId?stageName(currentLeagueStage(db,leagueId)):'regular';
  const defaults={stage,matchups:[]};
  if(!leagueId||stage==='regular')return defaults;
  const keys=new Map(db.prepare('SELECT TeamSubmissionId,ExternalTeamId FROM SeasonTeams WHERE SeasonId=? AND ExternalTeamId IS NOT NULL')
    .all(season.SeasonId).map(team=>[team.ExternalTeamId,team.TeamSubmissionId]));
  function add(team1,team2,bestOf,formats) {
    const a=keys.get(team1),b=keys.get(team2);
    if(a&&b&&a!==b)defaults.matchups.push({a,b,stage,bestOf,formats});
  }
  if(stage==='tiebreaker'&&hasTable(db,'LeagueQualificationStages')) {
    const snapshot=db.prepare('SELECT SnapshotJson FROM LeagueQualificationStages WHERE LeagueId=?').get(leagueId);
    for(const pool of JSON.parse(snapshot?.SnapshotJson||'{}').pools||[]) {
      if(![1,3].includes(pool.bestOf))continue;
      for(const [i,team] of pool.teams.entries())for(const other of pool.teams.slice(i+1))add(team.TeamId,other.TeamId,pool.bestOf);
    }
  }
  if(stage==='playoff') {
    const row=hasTable(db,'PlayoffBracket')&&db.prepare('SELECT PlayoffStructure FROM PlayoffBracket WHERE LeagueId=?').get(leagueId);
    const bracket=JSON.parse(row?.PlayoffStructure||'{}');
    const final=bracket.grandFinals?.[0];
    const settings=hasTable(db,'MatchResultsSettings')&&db.prepare('SELECT GrandFinalBestOf FROM MatchResultsSettings WHERE Id=1').get();
    const bestOf=Number(final?.bestOf||settings?.GrandFinalBestOf);
    if(finalFormats.includes(bestOf)) {
      defaults.grandFinal=bestOf;
      if(final&&!final.seriesId)add(final.team1Id,final.team2Id,bestOf);
    }
    // Keep explicit finals possible before seeding. Known upper and lower
    // bracket matches must use the same BO3 rules as the bracket editor.
    for(const match of playoffMatches(bracket)) {
      if(bracket.grandFinals?.includes(match)||match.seriesId||playoffResult(match).complete)continue;
      add(match.team1Id,match.team2Id,3,[3]);
    }
  }
  return defaults;
}

// Widen the format constraint without changing fixture IDs, revisions or links.
export function migrateFixtureFormats(db) {
  const old=/CHECK\s*\(\s*BestOf\s+IN\s*\(\s*(?:1\s*,\s*)?2\s*,\s*3\s*,\s*5\s*\)\s*\)/i;
  const read=()=>db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ScheduledEvents'").get()?.sql;
  if(!old.test(read()||''))return;
  if(db.inTransaction)throw new Error('Initialize scheduling outside an existing transaction');
  const foreignKeys=db.pragma('foreign_keys',{simple:true});
  try {
    db.pragma('foreign_keys = OFF');
    db.transaction(()=>{
      const sql=read();if(!old.test(sql))return;
      const objects=db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='ScheduledEvents' AND type IN ('index','trigger') AND sql IS NOT NULL").all();
      const sequence=db.prepare("SELECT seq FROM sqlite_sequence WHERE name='ScheduledEvents'").get()?.seq||0;
      const columns=db.pragma('table_info(ScheduledEvents)').map(c=>'"'+c.name.replaceAll('"','""')+'"').join(',');
      db.exec(sql.replace(old,'CHECK(BestOf IN (1,2,3,5,7,9))').replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`\[]?ScheduledEvents["`\]]?\s*/i,'CREATE TABLE ScheduledEvents_format_migration '));
      db.exec(`INSERT INTO ScheduledEvents_format_migration(${columns}) SELECT ${columns} FROM ScheduledEvents;
        DROP TABLE ScheduledEvents;ALTER TABLE ScheduledEvents_format_migration RENAME TO ScheduledEvents;`);
      for(const object of objects)db.exec(object.sql);
      db.prepare("UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name='ScheduledEvents'").run(sequence);
      if(db.pragma('foreign_key_check(ScheduledEvents)').length)throw new Error('Fixture format migration found invalid references');
    }).immediate();
  }finally{db.pragma(`foreign_keys = ${foreignKeys?'ON':'OFF'}`);}
}
