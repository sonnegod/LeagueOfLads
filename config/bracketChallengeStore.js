import {challengeResults,challengeScore,projectChallengePicks,snapshotChallengeBracket} from '../shared/bracketChallenge.js';
import {playoffHasResult,playoffMatches,playoffSources} from '../shared/playoffBracket.js';
import {hasTable,resultsChanged} from './matchResultsSchema.js';
import {readPlayoffBracket} from './playoffBracketAdmin.js';
import {crossoverMatches,crossoverStarted} from './playoffCrossover.js';

const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const find=(db,id)=>db.prepare(`SELECT c.*, (r.LeagueId IS NOT NULL AND r.ClosedAtUtc IS NULL) CrossoverOpen
  FROM PlayoffChallenges c LEFT JOIN PlayoffChallengeCorrections r USING(LeagueId) WHERE c.LeagueId=?`).get(id);
const publicEntry=row=>row?{id:row.EntryId,name:row.PlayerName,picks:JSON.parse(row.PicksJson),revision:row.Revision}:null;

export function ensureBracketChallengeSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS PlayoffChallenges (
    LeagueId INTEGER PRIMARY KEY, BracketJson TEXT NOT NULL,
    PublishedAtUtc TEXT NOT NULL, LockedAtUtc TEXT
  );
  CREATE TABLE IF NOT EXISTS PlayoffChallengeCorrections (
    LeagueId INTEGER PRIMARY KEY REFERENCES PlayoffChallenges(LeagueId),
    OriginalBracketJson TEXT NOT NULL, OriginalEntriesJson TEXT NOT NULL, ClosedAtUtc TEXT
  );
  CREATE TABLE IF NOT EXISTS PlayoffChallengeEntries (
    EntryId INTEGER PRIMARY KEY, LeagueId INTEGER NOT NULL REFERENCES PlayoffChallenges(LeagueId),
    PlayerId INTEGER NOT NULL, PlayerName TEXT NOT NULL, PicksJson TEXT NOT NULL,
    Revision INTEGER NOT NULL DEFAULT 1, UNIQUE (LeagueId,PlayerId)
  );`);
  db.transaction(()=>{
    if(db.pragma('table_info(PlayoffChallenges)').some(column=>column.name==='ClosesAtUtc')) {
      db.exec('ALTER TABLE PlayoffChallenges DROP COLUMN ClosesAtUtc');
    }
  }).immediate();
}

function playoffsStarted(db,id,official) {
  if(playoffMatches(official.playoffBracket).some(match=>playoffHasResult(match)||official.matchDetails[match.id]?.seriesId))return true;
  if(hasTable(db,'SeriesInfo')&&db.prepare("SELECT 1 FROM SeriesInfo WHERE LeagueId=? AND Stage='p' LIMIT 1").get(id))return true;
  const boundary=db.prepare('SELECT TieBreakerEndMatchId FROM LeagueStageBoundaries WHERE LeagueId=?').get(id)?.TieBreakerEndMatchId;
  if(boundary!=null&&['LiveMatchCurrentState','MatchLeague'].some(table=>hasTable(db,table)&&
    db.prepare(`SELECT 1 FROM ${table} WHERE LeagueId=? AND MatchId>? LIMIT 1`).get(id,boundary)))return true;
  if(hasTable(db,'TrackedLeagueMatches')&&db.prepare(`SELECT 1 FROM TrackedLeagueMatches
    WHERE LeagueId=? AND Stage='p' AND MatchId>? LIMIT 1`).get(id,boundary??0))return true;
  return hasTable(db,'ScheduledEvents')&&db.prepare(`SELECT 1 FROM ScheduledEvents e JOIN LeagueSeasons s USING(SeasonId)
    WHERE s.ExternalLeagueId=? AND e.Stage='playoff' AND (e.StartedAtUtc IS NOT NULL OR e.Status IN ('started','completed')) LIMIT 1`).get(id);
}

function currentChallenge(db,id,now,official,row=find(db,id)) {
  if(row?.CrossoverOpen) {
    if(!crossoverStarted(db,id,official||readPlayoffBracket(db,id)))return row;
    closeCorrection(db,id,now);
    return find(db,id);
  }
  if(!row||row.LockedAtUtc||!playoffsStarted(db,id,official||readPlayoffBracket(db,id)))return row;
  lockEntries(db,id,now);
  return find(db,id);
}

function closeCorrection(db,id,now) {
  const changed=db.prepare('UPDATE PlayoffChallengeCorrections SET ClosedAtUtc=? WHERE LeagueId=? AND ClosedAtUtc IS NULL')
    .run(now,id).changes;
  if(changed&&hasTable(db,'MatchResultsState'))resultsChanged(db);
}

function lockEntries(db,id,now) {
  const changed=db.prepare('UPDATE PlayoffChallenges SET LockedAtUtc=? WHERE LeagueId=? AND LockedAtUtc IS NULL')
    .run(now,id).changes;
  if(changed&&hasTable(db,'MatchResultsState'))resultsChanged(db);
}

function metadata(row) {
  return row?{publishedAt:row.PublishedAtUtc,lockedAt:row.LockedAtUtc,
    ...(row.CrossoverOpen?{editableMatchIds:crossoverMatches}:{})}:null;
}

export function bracketChallengeStatus(db,id,official) {
  return metadata(currentChallenge(db,id,new Date().toISOString(),official));
}

export function publishBracketChallenge(db,id,{revision},audit,clock=()=>new Date()) {
  const result=db.transaction(()=>{
    const now=clock().toISOString();
    const official=readPlayoffBracket(db,id);
    if(!official.playoffBracket)fail('Publish the official bracket before opening the challenge.',409);
    const existing=currentChallenge(db,id,now,official);
    if(existing?.LockedAtUtc||(!existing&&playoffsStarted(db,id,official)))return null;
    if(existing)return {challenge:metadata(existing),opened:false};
    if(revision!==official.revision)fail('The official bracket changed. Reload the editor and try again.',409);
    const bracket=official.playoffBracket,matches=playoffMatches(bracket),sources=playoffSources(bracket);
    if(!matches.length||bracket.grandFinals?.length!==1||matches.some(item=>[1,2].some(slot=>
      !sources.has(`${item.id}:${slot}`)&&!Number(item[`team${slot}Id`]))))fail('Publish a bracket with all starting teams assigned.',409);
    db.prepare('INSERT INTO PlayoffChallenges(LeagueId,BracketJson,PublishedAtUtc) VALUES(?,?,?)')
      .run(id,JSON.stringify(snapshotChallengeBracket(bracket)),now);
    if(hasTable(db,'MatchResultsState'))resultsChanged(db);
    return {challenge:metadata(find(db,id)),opened:true};
  }).immediate();
  if(!result)fail('The challenge is locked or playoff play has already begun.',409);
  if(result.opened)audit('Bracket Challenge',`Opened challenge for league ${id}`);
  return {challenge:result.challenge};
}

export function closeBracketChallenge(db,id,audit,clock=()=>new Date()) {
  const result=db.transaction(()=>{
    const now=clock().toISOString();
    const existing=currentChallenge(db,id,now);
    if(!existing)fail('Open the challenge before closing entries.',409);
    if(existing.CrossoverOpen) {
      closeCorrection(db,id,now);
      return {challenge:metadata(find(db,id)),closed:true};
    }
    if(existing.LockedAtUtc)return {challenge:metadata(existing),closed:false};
    lockEntries(db,id,now);
    return {challenge:metadata(find(db,id)),closed:true};
  }).immediate();
  if(result.closed)audit('Bracket Challenge',`Closed entries for league ${id}`);
  return {challenge:result.challenge};
}

export function readBracketChallenge(db,id,playerId,entryId=null,now=new Date()) {
  if(!id)return {challenge:null};
  const existing=find(db,id);
  if(!existing)return {challenge:null};
  const official=readPlayoffBracket(db,id);
  const row=currentChallenge(db,id,now.toISOString(),official,existing);
  const own=playerId?publicEntry(db.prepare('SELECT * FROM PlayoffChallengeEntries WHERE LeagueId=? AND PlayerId=?').get(id,playerId)):null;
  const entryCount=db.prepare('SELECT COUNT(*) AS count FROM PlayoffChallengeEntries WHERE LeagueId=?').get(id).count;
  const data={challenge:metadata(row),bracket:JSON.parse(row.BracketJson),own,entryCount};
  if(!row.LockedAtUtc) {
    if(entryId!=null)fail('Entries are private until the challenge locks.',403);
    return data;
  }
  const results=challengeResults(official.playoffBracket,official.matchDetails);
  if(entryId!=null) {
    const entry=publicEntry(db.prepare('SELECT * FROM PlayoffChallengeEntries WHERE LeagueId=? AND EntryId=?').get(id,entryId));
    if(!entry)fail('Bracket entry not found.',404);
    return {entry,results};
  }
  const standings=db.prepare('SELECT * FROM PlayoffChallengeEntries WHERE LeagueId=?').all(id).map(publicEntry)
    .map(entry=>({id:entry.id,name:entry.name,points:challengeScore(entry.picks,results)}))
    .sort((a,b)=>b.points-a.points||a.name.localeCompare(b.name)||a.id-b.id);
  standings.forEach((entry,index)=>{
    const previous=standings[index-1];
    entry.rank=previous?.points===entry.points?previous.rank:index+1;
  });
  return {...data,results,standings};
}

export function saveBracketChallengeEntry(db,id,playerId,fallbackName,{picks,revision},clock=()=>new Date()) {
  if(!picks||typeof picks!=='object'||Array.isArray(picks))fail('Provide bracket picks.');
  const result=db.transaction(()=>{
    const row=currentChallenge(db,id,clock().toISOString());
    if(!row)return {error:'The challenge has not opened.'};
    if(row.LockedAtUtc&&!row.CrossoverOpen)return {error:'Entries are locked.'};
    const select=db.prepare('SELECT * FROM PlayoffChallengeEntries WHERE LeagueId=? AND PlayerId=?');
    const before=select.get(id,playerId);
    if(row.CrossoverOpen) {
      if(!before)return {error:'Only existing entrants may update crossover picks.'};
      const saved=JSON.parse(before.PicksJson);
      for(const key of new Set([...Object.keys(saved),...Object.keys(picks)])) {
        if(!crossoverMatches.includes(key)&&saved[key]!==picks[key])
          return {error:'Only LB11 through LB14 and the grand final can be changed.'};
      }
    }
    if(revision!==(before?.Revision??0))return {error:'Your saved entry changed. Reload it before trying again.'};
    const normalized=projectChallengePicks(JSON.parse(row.BracketJson),picks).picks;
    if(Object.keys(normalized).length!==Object.keys(picks).length)fail('Choose a team that reaches each selected series in your bracket.');
    if(!before&&!Object.keys(normalized).length)fail('Make at least one pick to enter the challenge.');
    const playerName=db.prepare('SELECT PlayerName FROM PlayerInfo WHERE PlayerId=?').get(playerId)?.PlayerName||fallbackName||'Player';
    db.prepare(`INSERT INTO PlayoffChallengeEntries(LeagueId,PlayerId,PlayerName,PicksJson) VALUES(?,?,?,?)
      ON CONFLICT(LeagueId,PlayerId) DO UPDATE SET PlayerName=excluded.PlayerName,PicksJson=excluded.PicksJson,Revision=Revision+1`)
      .run(id,playerId,String(playerName).slice(0,100),JSON.stringify(normalized));
    return {own:publicEntry(select.get(id,playerId))};
  }).immediate();
  if(result.error)fail(result.error,409);
  return result;
}
