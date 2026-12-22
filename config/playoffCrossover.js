import {playoffMatches,playoffHasResult} from '../shared/playoffBracket.js';
import {projectChallengePicks} from '../shared/bracketChallenge.js';
import {hasTable,resultsChanged} from './matchResultsSchema.js';
import {readPlayoffBracket} from './playoffBracketAdmin.js';
import {markBettingDirty} from '../betting/refreshQueue.js';

const season22=20285;
const lb11='lb-r4-m1',lb12='lb-r4-m2';
export const crossoverMatches=[lb11,lb12,'lb-r5-m1','lb-r6-m1','gf-m1'];

function crossSemifinals(bracket) {
  const [first,second]=bracket?.upperBracket?.[1]?.matches||[];
  if(first?.id!=='ub-r2-m1'||second?.id!=='ub-r2-m2'||first.loserTo!==lb11||second.loserTo!==lb12)return false;
  const drops=bracket.lowerBracket?.[3]?.matches;
  if(drops?.length!==2||drops[0].id!==lb11||drops[1].id!==lb12)return false;
  first.loserTo=lb12;
  second.loserTo=lb11;
  return true;
}

// Keep valid picks in place. A predicted semifinal loser can follow its new
// path only when it doesn't displace another valid pick in that matchup.
function correctedPicks(bracket,original) {
  const {matches,picks}=projectChallengePicks(bracket,original);
  const choices={...original};
  for(const [id,other] of [[lb11,lb12],[lb12,lb11]]) {
    const match=matches.find(item=>item.id===id);
    if(!picks[id]&&original[other]&&match.teams[1]?.id===original[other])choices[id]=original[other];
  }
  return projectChallengePicks(bracket,choices).picks;
}

export function crossoverStarted(db,id,official) {
  const affected=playoffMatches(official.playoffBracket).filter(match=>crossoverMatches.includes(match.id));
  if(affected.length!==crossoverMatches.length)return true;
  return affected.some(match=>{
    const detail=official.matchDetails[match.id];
    if(playoffHasResult(match)||detail.seriesId||detail.live||detail.seriesStatus==='needs_review')return true;
    if(detail.eventId&&db.prepare(`SELECT 1 FROM ScheduledEvents WHERE EventId=?
      AND (StartedAtUtc IS NOT NULL OR Status IN ('started','completed'))`).get(detail.eventId))return true;
    if(!match.team1Id||!match.team2Id)return false;
    return hasTable(db,'LiveMatchCurrentState')&&db.prepare(`SELECT 1 FROM LiveMatchCurrentState
      WHERE LeagueId=? AND ((RadiantTeamId=? AND DireTeamId=?) OR (RadiantTeamId=? AND DireTeamId=?))`)
      .get(id,match.team1Id,match.team2Id,match.team2Id,match.team1Id);
  });
}

// Season 22 was published before the generator crossed UB5 and UB6. Repair
// the saved paths together, without regenerating the bracket or unlocking it.
export function correctSeason22Crossover(db,audit) {
  return db.transaction(()=>{
    const row=db.prepare(`SELECT PlayoffStructure FROM PlayoffBracket JOIN LeagueInfo USING(LeagueId)
      WHERE LeagueId=? AND Active=1 AND NOT EXISTS (
        SELECT 1 FROM PlayoffChallengeCorrections WHERE LeagueId=PlayoffBracket.LeagueId)`).get(season22);
    if(!row?.PlayoffStructure)return;
    const bracket=JSON.parse(row.PlayoffStructure);
    if(bracket?.upperBracket?.[0]?.matches?.length!==4||bracket.lowerBracket?.[0]?.matches?.length!==4
      ||!crossSemifinals(bracket))return;
    const official=readPlayoffBracket(db,season22);
    if(crossoverStarted(db,season22,official)||bracket.lowerBracket[3].matches.some(match=>
      match.team2Id||official.matchDetails[match.id].eventId))return;

    const challenge=db.prepare('SELECT * FROM PlayoffChallenges WHERE LeagueId=?').get(season22);
    if(challenge) {
      const snapshot=JSON.parse(challenge.BracketJson);
      if(!challenge.LockedAtUtc||!crossSemifinals(snapshot))return;
      const entries=db.prepare('SELECT EntryId,PicksJson,Revision FROM PlayoffChallengeEntries WHERE LeagueId=?').all(season22);
      db.prepare(`INSERT INTO PlayoffChallengeCorrections(LeagueId,OriginalBracketJson,OriginalEntriesJson)
        VALUES(?,?,?)`).run(season22,challenge.BracketJson,JSON.stringify(entries));
      db.prepare('UPDATE PlayoffChallenges SET BracketJson=? WHERE LeagueId=?').run(JSON.stringify(snapshot),season22);
      const update=db.prepare('UPDATE PlayoffChallengeEntries SET PicksJson=?,Revision=Revision+1 WHERE EntryId=?');
      for(const entry of entries) {
        const picks=correctedPicks(snapshot,JSON.parse(entry.PicksJson));
        update.run(JSON.stringify(picks),entry.EntryId);
      }
    }
    db.prepare('UPDATE PlayoffBracket SET PlayoffStructure=? WHERE LeagueId=?').run(JSON.stringify(bracket),season22);
    if(hasTable(db,'MatchResultsState'))resultsChanged(db);
    if(hasTable(db,'BettingRefreshState'))markBettingDirty(db,new Date(),{refreshAnalytics:true});
    audit('Playoff Bracket','Corrected Season 22 semifinal drops to UB5 → LB12 and UB6 → LB11.');
  }).immediate();
}
