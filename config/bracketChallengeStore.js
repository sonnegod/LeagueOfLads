import {localToUtc} from '../betting/scheduleParser.js';
import {challengeResults,challengeScore,projectChallengePicks,snapshotChallengeBracket} from '../shared/bracketChallenge.js';
import {playoffHasResult,playoffMatches,playoffSources} from '../shared/playoffBracket.js';
import {hasTable} from './matchResultsSchema.js';
import {readPlayoffBracket} from './playoffBracketAdmin.js';

const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const fields='LeagueId,ClosesAtUtc,PublishedAtUtc,LockedAtUtc,BracketJson';
const find=(db,id)=>db.prepare(`SELECT ${fields} FROM PlayoffChallenges WHERE LeagueId=?`).get(id);
const publicEntry=row=>row?{id:row.EntryId,name:row.PlayerName,picks:JSON.parse(row.PicksJson),revision:row.Revision}:null;

export function ensureBracketChallengeSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS PlayoffChallenges (
    LeagueId INTEGER PRIMARY KEY, BracketJson TEXT NOT NULL,
    ClosesAtUtc TEXT NOT NULL, PublishedAtUtc TEXT NOT NULL, LockedAtUtc TEXT
  );
  CREATE TABLE IF NOT EXISTS PlayoffChallengeEntries (
    EntryId INTEGER PRIMARY KEY, LeagueId INTEGER NOT NULL REFERENCES PlayoffChallenges(LeagueId),
    PlayerId INTEGER NOT NULL, PlayerName TEXT NOT NULL, PicksJson TEXT NOT NULL,
    Revision INTEGER NOT NULL DEFAULT 1, UNIQUE (LeagueId,PlayerId)
  );`);
}

function playoffsStarted(db,id,official) {
  if(playoffMatches(official.playoffBracket).some(match=>playoffHasResult(match)||official.matchDetails[match.id]?.seriesId))return true;
  if(hasTable(db,'SeriesInfo')&&db.prepare("SELECT 1 FROM SeriesInfo WHERE LeagueId=? AND Stage='p' LIMIT 1").get(id))return true;
  const boundary=db.prepare('SELECT TieBreakerEndMatchId FROM LeagueStageBoundaries WHERE LeagueId=?').get(id)?.TieBreakerEndMatchId;
  if(boundary!=null&&['LiveMatchCurrentState','MatchLeague'].some(table=>hasTable(db,table)&&
    db.prepare(`SELECT 1 FROM ${table} WHERE LeagueId=? AND MatchId>? LIMIT 1`).get(id,boundary)))return true;
  if(hasTable(db,'TrackedLeagueMatches')&&db.prepare(`SELECT 1 FROM TrackedLeagueMatches
    WHERE LeagueId=? AND Stage='p' AND MatchId>? LIMIT 1`).get(id,boundary??0))return true;
  return hasTable(db,'ScheduledEvents')&&db.prepare(`SELECT 1 FROM ScheduledEvents JOIN LeagueSeasons USING(SeasonId)
    WHERE ExternalLeagueId=? AND Stage='playoff' AND (StartedAtUtc IS NOT NULL OR Status IN ('started','completed')) LIMIT 1`).get(id);
}

function currentChallenge(db,id,now,official) {
  const row=find(db,id);
  if(!row||row.LockedAtUtc)return row;
  if(row.ClosesAtUtc>now&&!playoffsStarted(db,id,official||readPlayoffBracket(db,id)))return row;
  if(row.ClosesAtUtc<=now) {
    db.prepare('UPDATE PlayoffChallenges SET LockedAtUtc=ClosesAtUtc WHERE LeagueId=? AND LockedAtUtc IS NULL AND ClosesAtUtc<=?').run(id,now);
  }else {
    db.prepare('UPDATE PlayoffChallenges SET LockedAtUtc=MIN(ClosesAtUtc,?) WHERE LeagueId=? AND LockedAtUtc IS NULL').run(now,id);
  }
  return find(db,id);
}

function metadata(row) {
  return row?{closesAt:row.ClosesAtUtc,publishedAt:row.PublishedAtUtc,lockedAt:row.LockedAtUtc}:null;
}

export function bracketChallengeStatus(db,id,official) {
  return metadata(currentChallenge(db,id,new Date().toISOString(),official));
}

export function publishBracketChallenge(db,id,{localDeadline,revision},audit,clock=()=>new Date()) {
  const match=typeof localDeadline==='string'&&localDeadline.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if(!match)fail('Enter a closing date and time in Eastern time.');
  const [year,month,day,hour,minute]=match.slice(1).map(Number);
  const {utc,error}=localToUtc({year,month,day,hour,minute});
  if(error)fail('Choose a valid, unambiguous Eastern time.');
  const result=db.transaction(()=>{
    const now=clock().toISOString();
    if(utc<=now)fail('The deadline must be in the future.');
    const official=readPlayoffBracket(db,id);
    if(!official.playoffBracket)fail('Publish the official bracket before opening the challenge.',409);
    const existing=currentChallenge(db,id,now,official);
    if(existing?.LockedAtUtc||(!existing&&playoffsStarted(db,id,official)))return null;
    if(!existing) {
      if(revision!==official.revision)fail('The official bracket changed. Reload the editor and try again.',409);
      const bracket=official.playoffBracket,matches=playoffMatches(bracket),sources=playoffSources(bracket);
      if(!matches.length||bracket.grandFinals?.length!==1||matches.some(item=>[1,2].some(slot=>
        !sources.has(`${item.id}:${slot}`)&&!Number(item[`team${slot}Id`]))))fail('Publish a bracket with all starting teams assigned.',409);
      db.prepare('INSERT INTO PlayoffChallenges(LeagueId,BracketJson,ClosesAtUtc,PublishedAtUtc) VALUES(?,?,?,?)')
        .run(id,JSON.stringify(snapshotChallengeBracket(bracket)),utc,now);
    }else {
      db.prepare('UPDATE PlayoffChallenges SET ClosesAtUtc=? WHERE LeagueId=?').run(utc,id);
    }
    return {challenge:metadata(find(db,id)),opened:!existing};
  }).immediate();
  if(!result)fail('The challenge is locked or playoff play has already begun.',409);
  audit('Bracket Challenge',`${result.opened?'Opened challenge':'Updated challenge deadline'} for league ${id} (${utc})`);
  return {challenge:result.challenge};
}

export function readBracketChallenge(db,id,playerId,entryId=null,now=new Date()) {
  if(!id)return {challenge:null};
  const row=currentChallenge(db,id,now.toISOString());
  if(!row)return {challenge:null};
  const own=playerId?publicEntry(db.prepare('SELECT * FROM PlayoffChallengeEntries WHERE LeagueId=? AND PlayerId=?').get(id,playerId)):null;
  const entryCount=db.prepare('SELECT COUNT(*) AS count FROM PlayoffChallengeEntries WHERE LeagueId=?').get(id).count;
  const data={challenge:metadata(row),bracket:JSON.parse(row.BracketJson),own,entryCount};
  if(!row.LockedAtUtc) {
    if(entryId!=null)fail('Entries are private until the challenge locks.',403);
    return data;
  }
  const official=readPlayoffBracket(db,id);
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
    if(row.LockedAtUtc)return {error:'Entries are locked.'};
    const select=db.prepare('SELECT * FROM PlayoffChallengeEntries WHERE LeagueId=? AND PlayerId=?');
    const before=select.get(id,playerId);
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
