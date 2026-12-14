import {playoffMatches,playoffResult,playoffSources} from './playoffBracket.js';

const paths=['id','bracket','round','matchNum','winnerTo','winnerToSlot','loserTo','loserToSlot'];

export function snapshotChallengeBracket(bracket) {
  const sources=playoffSources(bracket);
  function snapshot(match) {
    const seed=Object.fromEntries(paths.map(key=>[key,match[key]]));
    for(const slot of [1,2]) {
      if(sources.has(`${match.id}:${slot}`))continue;
      for(const field of ['Id','Name','Seed'])seed[`team${slot}${field}`]=match[`team${slot}${field}`];
    }
    return seed;
  }
  const rounds=list=>list.map(round=>({...round,matches:round.matches.map(snapshot)}));
  return {
    upperBracket:rounds(bracket.upperBracket),
    lowerBracket:rounds(bracket.lowerBracket),
    grandFinals:bracket.grandFinals.map(snapshot),
  };
}

export function projectChallengePicks(bracket,choices={}) {
  const matches=playoffMatches(bracket),sources=playoffSources(bracket);
  const byId=new Map(matches.map(match=>[match.id,match])),projected=new Map();
  function resolve(match) {
    if(projected.has(match.id))return projected.get(match.id);
    const teams=[1,2].map(slot=>{
      const source=sources.get(`${match.id}:${slot}`);
      if(source)return resolve(byId.get(source.matchId))[source.kind];
      const id=Number(match[`team${slot}Id`]);
      return id?{id,name:String(match[`team${slot}Name`]||`Team ${id}`),seed:match[`team${slot}Seed`]}:null;
    });
    const choice=Object.hasOwn(choices,match.id)?choices[match.id]:null;
    const winner=teams.find(team=>team&&team.id===choice)||null;
    const loser=winner&&teams.find(team=>team&&team.id!==winner.id)||null;
    const result={id:match.id,bracket:match.bracket,round:match.round,teams,winner,loser};
    projected.set(match.id,result);
    return result;
  }
  const predictions=matches.map(resolve);
  return {matches:predictions,picks:Object.fromEntries(predictions.filter(match=>match.winner)
    .map(match=>[match.id,match.winner.id]))};
}

export function challengeResults(bracket,details={}) {
  const finals=new Set(bracket?.grandFinals.map(match=>match.id));
  return Object.fromEntries(playoffMatches(bracket).flatMap(match=>{
    const recorded={...match,...details[match.id]};
    const result=playoffResult(recorded);
    if(!result.complete)return [];
    return [[match.id,{teamId:Number(match[`team${result.winnerSlot}Id`]),points:finals.has(match.id)?3:1}]];
  }));
}

export function challengeScore(picks,results) {
  return Object.entries(results).reduce((score,[matchId,result])=>score+(picks[matchId]===result.teamId?result.points:0),0);
}
