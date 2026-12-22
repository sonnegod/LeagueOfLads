export const finalFormats=[3,5,7,9];
export const fixtureFormats={regular:[2],tiebreaker:[1,3],playoff:finalFormats};

function matchup(defaults,stage,team1,team2) {
  return defaults?.matchups?.find(row=>row.stage===stage&&
    ((row.a===team1&&row.b===team2)||(row.a===team2&&row.b===team1)));
}

export function fixtureDefault(defaults,stage,team1,team2) {
  return matchup(defaults,stage,team1,team2)?.bestOf??fixtureFormats[stage]?.[0];
}

export function allowedFormats(defaults,stage,team1,team2) {
  return matchup(defaults,stage,team1,team2)?.formats??fixtureFormats[stage];
}
