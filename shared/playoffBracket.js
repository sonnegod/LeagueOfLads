export const playoffMatches=bracket=>[
  ...(bracket?.upperBracket||[]).flatMap(round=>round.matches||[]),
  ...(bracket?.lowerBracket||[]).flatMap(round=>round.matches||[]),
  ...(bracket?.grandFinals||[]),
];
export const playoffFormat=(match,finalDefault=null)=>Number(match?.bestOf)||(match?.bracket==='grand'?Number(finalDefault)||null:3);
export function playoffResult(match,bestOf=playoffFormat(match)) {
  const score=value=>value==null||value===''?0:Number(value);
  const a=score(match?.team1Score),b=score(match?.team2Score),target=bestOf?(bestOf+1)/2:null;
  const valid=Number.isInteger(a)&&Number.isInteger(b)&&a>=0&&b>=0
    &&(!target||a<=target&&b<=target&&a+b<=bestOf&&!(a===target&&b===target));
  const complete=valid&&Boolean(match?.team1Id&&match?.team2Id&&Number(match.team1Id)!==Number(match.team2Id))
    &&Boolean(target)&&(a===target||b===target)&&!['in_progress','needs_review','needs_format','closed'].includes(match.seriesStatus);
  return {valid,complete,a,b,target,winnerSlot:complete?(a>b?1:2):null,loserSlot:complete?(a>b?2:1):null};
}
export const playoffHasResult=match=>Boolean(match?.seriesId)||Number(match?.team1Score||0)!==0||Number(match?.team2Score||0)!==0;
export function playoffLabels(bracket) {
  const labels=new Map();
  for(const [key,prefix]of [['upperBracket','UB'],['lowerBracket','LB']]) {
    let index=0;for(const round of bracket?.[key]||[])for(const match of round.matches)labels.set(match.id,`${prefix}${++index}`);
  }
  (bracket?.grandFinals||[]).forEach((match,index)=>labels.set(match.id,(bracket.grandFinals.length>1?`GF${index+1}`:'GF')));
  return labels;
}
export function playoffSources(bracket) {
  const sources=new Map();
  for(const match of playoffMatches(bracket))for(const [target,slot,kind]of [
    [match.winnerTo,match.winnerToSlot||1,'winner'],[match.loserTo,match.loserToSlot||2,'loser'],
  ])if(target)sources.set(`${target}:${slot}`,{matchId:match.id,kind});
  return sources;
}
export function playoffSlotLabel(bracket,matchId,slot) {
  const source=playoffSources(bracket).get(`${matchId}:${slot}`);
  if(!source)return 'Select team';
  return `${source.kind==='winner'?'Winner':'Loser'} of ${playoffLabels(bracket).get(source.matchId)||source.matchId}`;
}

// Resolve a bracket in dependency order. A changed feeder cannot silently
// replace a participant in a downstream match that already has a result.
export function resolvePlayoffProgression(input) {
  const bracket=structuredClone(input),matches=playoffMatches(bracket),byId=new Map(matches.map(match=>[match.id,match]));
  const sources=playoffSources(bracket),done=new Set(),visiting=new Set(),errors=[];
  function visit(match) {
    if(done.has(match.id))return;
    if(visiting.has(match.id)){errors.push('The bracket contains a circular match path.');return;}
    visiting.add(match.id);
    for(const slot of [1,2]) {
      const source=sources.get(`${match.id}:${slot}`);if(!source)continue;
      const feeder=byId.get(source.matchId);if(!feeder){errors.push('A bracket match path is missing.');continue;}
      visit(feeder);const result=playoffResult(feeder),from=source.kind==='winner'?result.winnerSlot:result.loserSlot;
      const expected=from?Number(feeder[`team${from}Id`])||null:null;
      if((Number(match[`team${slot}Id`])||null)!==expected&&playoffHasResult(match)) {
        errors.push(`${playoffLabels(bracket).get(match.id)} already has a result; correct its recorded series before changing an earlier result.`);continue;
      }
      match[`team${slot}Id`]=expected;
      match[`team${slot}Name`]=from?feeder[`team${from}Name`]||null:null;
      match[`team${slot}Seed`]=from?feeder[`team${from}Seed`]||null:null;
    }
    visiting.delete(match.id);done.add(match.id);
  }
  for(const match of matches)visit(match);
  return {bracket,errors:[...new Set(errors)]};
}

// Only slots without a feeder are editable. They can include a later-round
// bye or just one side of a lower match receiving an upper loss.
export function playoffStartingSlots(bracket) {
  const sources = playoffSources(bracket);
  return playoffMatches(bracket).flatMap(match => [1,2]
    .filter(slot => !sources.has(`${match.id}:${slot}`))
    .map(slot => ({match,slot})));
}

function seededDraw(count, minimum = 1) {
  let order = [1];
  while (order.length < Math.max(count, minimum)) {
    order = order.flatMap(seed => [seed, order.length * 2 + 1 - seed]);
  }
  return order.map(seed => seed <= count ? {seed} : null);
}

const pairs = entries => Array.from({length: entries.length / 2}, (_,i) => entries.slice(i*2,i*2+2));

export function playoffSetupProblem(upper, lower) {
  if (![upper,lower].every(n => Number.isSafeInteger(n) && n >= 0)) return 'Choose whole numbers of upper and lower teams.';
  if (upper < 2 || upper + lower < 3) return 'Playoffs need at least two upper teams and three teams in total.';
  if (2 * upper + lower - 2 > 256) return 'This playoff field exceeds the 256 series limit.';
  return '';
}

// Build from the sources for each match. A bye carries its one source
// forward, so it never creates a game, prediction or elimination.
function playoffDraw(teams, {firstRoundDrops = false} = {}) {
  const upper = teams.filter(team => team.Bracket === 'upper').length;
  const lower = teams.filter(team => team.Bracket === 'lower').length;
  if (firstRoundDrops && lower !== upper / 2)
    throw new Error('First-round drops require one lower entrant per upper opening match.');
  const problem = playoffSetupProblem(upper,lower);
  if (problem) throw new Error(problem);

  const bracket = {upperBracket:[], lowerBracket:[], grandFinals:[]};
  const seeds = new Map();
  function connect(source, target, slot) {
    if (source.seed) {
      seeds.set(`${target.id}:${slot}`,source.seed);
    } else if (source.loser) {
      source.match.loserTo = target.id;
      if (slot !== 2) source.match.loserToSlot = slot;
      target.isDropRound = true;
      target.dropSourceRound = source.match.round;
    } else {
      source.match.winnerTo = target.id;
      source.match.winnerToSlot = slot;
    }
  }

  function playRound(kind, pairings) {
    const rounds = bracket[kind+'Bracket'], round = rounds.length+1, matches = [];
    const winners = pairings.map(([a,b]) => {
      if (!a || !b) return a || b;
      const matchNum = matches.length+1;
      const match = {
        id:`${kind === 'upper' ? 'ub' : 'lb'}-r${round}-m${matchNum}`,
        bracket:kind, round, matchNum,
        team1Id:null, team1Name:null, team2Id:null, team2Name:null,
        team1Score:0, team2Score:0, seriesId:null, loserTo:null,
      };
      if (kind === 'lower') match.isDropRound = false;
      connect(a,match,1);
      connect(b,match,2);
      matches.push(match);
      return {match};
    });
    if (matches.length) rounds.push({round,matches});
    return winners;
  }

  let top = seededDraw(upper);
  const drops = [];
  while (top.length > 1) {
    top = playRound('upper',pairs(top));
    const losses = top.map(entry => entry.match ? {match:entry.match,loser:true} : null);
    // Alternate sides so a team's previous opponent takes the other lower path.
    if (drops.length % 2 === 1) losses.reverse();
    drops.push(losses);
  }

  // With many upper byes, each next-round match has at most one opening
  // loser. Use one lower path per such match (e.g. Season 7's six upper teams).
  const opening = drops[0];
  if (opening.filter(Boolean).length <= opening.length / 2) {
    drops[0] = pairs(opening).map(([a,b]) => a || b);
  }
  const paths = drops[0].length;
  let bottom = seededDraw(lower,paths);
  // Play as many lower preliminaries as needed before the first upper losses.
  while (bottom.length > paths) bottom = playRound('lower',pairs(bottom));
  for (const losses of drops) {
    if (bottom.length > losses.length) bottom = playRound('lower',pairs(bottom));
    bottom = playRound('lower',losses.map((loss,i) => [bottom[i],loss]));
  }

  const final = {id:'gf-m1',bracket:'grand',round:1,team1Id:null,team2Id:null,team1Score:0,team2Score:0,seriesId:null};
  connect(top[0],final,1);
  connect(bottom[0],final,2);
  bracket.grandFinals.push(final);
  return {bracket,seeds};
}

// Reverse whole destinations, including the side of the match. Two upper
// losses can feed opposite sides of the same lower match.
export function reversePlayoffDrops(input) {
  const bracket = structuredClone(input);
  for (const {matches} of bracket.upperBracket) {
    const drops = matches.map(match => [match.loserTo,match.loserToSlot]).reverse();
    matches.forEach((match,i) => {
      const [target,slot] = drops[i];
      match.loserTo = target;
      if (slot) match.loserToSlot = slot;
      else delete match.loserToSlot;
    });
  }
  return bracket;
}

export function generatePlayoffBracket(teams,options) {
  const {bracket} = playoffDraw(teams,options);
  return options?.mirrorUpperDrops ? reversePlayoffDrops(bracket) : bracket;
}

export function suggestPlayoffSeeding(input,teams) {
  const bracket = structuredClone(input);
  const {seeds} = playoffDraw(teams);
  const slots = playoffStartingSlots(bracket);
  const rank = ({match,slot}) => seeds.get(`${match.id}:${slot}`);
  for (const pool of ['upper','lower']) {
    const ranked = teams.filter(team => team.Bracket === pool)
      .sort((a,b) => Number(a.Seed)-Number(b.Seed) || Number(a.TeamId)-Number(b.TeamId));
    // Higher seeds get the later starts, including uneven lower draws.
    const starts = slots.filter(({match}) => match.bracket === pool)
      .sort((a,b) => b.match.round-a.match.round || rank(a)-rank(b));
    starts.forEach(({match,slot},i) => {
      match[`team${slot}Id`] = ranked[i]?.TeamId || null;
      match[`team${slot}Name`] = ranked[i]?.TeamName || null;
      match[`team${slot}Seed`] = ranked[i]?.Seed || null;
    });
  }
  return bracket;
}

