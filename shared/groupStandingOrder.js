export const standingTeamKey = team => team.TeamId > 0 ? `team:${team.TeamId}` : `entry:${team.EntryId}`;

const number = value => Number(value) || 0;
export const standingRecord = team => [number(team.Wins), number(team.Losses), number(team.Neustadtl ?? team.Score)];
export const sameStandingRecord = (a, b) => Boolean(a && b) && standingRecord(a).every((value, index) => value === standingRecord(b)[index]);

