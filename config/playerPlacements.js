import { playoffMatches, playoffResult } from '../shared/playoffBracket.js';
import { readPlayoffBracket } from './playoffBracketAdmin.js';
import { legacyMembersSql } from './legacyTeamRosters.js';

// Some completed website brackets predate saved series formats. A short score
// alone is inconclusive, but the team that advanced also played the next round.
function historicalLoserSlot(game, match, result, bracket, details) {
  if (game.bestOf || match.seriesStatus || match.eventId || match.live || !result.valid
    || result.a === result.b || !game.winnerTo || !game.winnerToSlot) return null;
  const next = playoffMatches(bracket).find(candidate => candidate.id === game.winnerTo);
  if (!next) return null;
  const played = { ...next, ...details[next.id] };
  const winnerSlot = result.a > result.b ? 1 : 2;
  const leader = Number(match[`team${winnerSlot}Id`]);
  const other = Number(match[`team${3 - winnerSlot}Id`]);
  if (!(leader > 0 && other > 0 && leader !== other) || !playoffResult(played).complete
    || Number(played[`team${game.winnerToSlot}Id`]) !== leader
    || Number(played[`team${3 - game.winnerToSlot}Id`]) === other) return null;
  return 3 - winnerSlot;
}

// Each lower-bracket round eliminates one group of tied teams. Count from the
// final backwards so an unfinished round still reserves all its finishing spots.
export function playoffPlacements({ playoffBracket, matchDetails = {} }, championTeamId = null) {
  const places = new Map();
  if (!playoffBracket) return places;
  let first = 3;
  for (const round of [...playoffBracket.lowerBracket].reverse()) {
    const games = round.matches.filter(game => !game.loserTo);
    const last = first + games.length - 1;
    for (const game of games) {
      const match = { ...game, ...matchDetails[game.id] };
      const result = playoffResult(match);
      const loserSlot = result.loserSlot || (championTeamId &&
        historicalLoserSlot(game, match, result, playoffBracket, matchDetails));
      if (loserSlot) places.set(Number(match[`team${loserSlot}Id`]), { first, last });
    }
    first = last + 1;
  }

  const final = playoffBracket.grandFinals?.at(-1);
  if (!final) return places;
  const match = { ...final, ...matchDetails[final.id], bracket: 'grand' };
  const result = playoffResult(match);
  const teams = [Number(match.team1Id), Number(match.team2Id)];
  if (!teams.every(id => id > 0) || teams[0] === teams[1]) return places;
  let winner = result.winnerSlot && teams[result.winnerSlot - 1];
  // Early website finals lack BestOf. Only use a recorded season champion
  // when the published final score agrees and there is no disputed result.
  if (!match.bestOf && !match.seriesStatus && championTeamId && result.valid && result.a !== result.b) {
    winner = result.a > result.b ? teams[0] : teams[1];
  }
  if (winner && (!championTeamId || winner === championTeamId)) {
    places.set(winner, { first: 1, last: 1 });
    places.set(teams.find(id => id !== winner), { first: 2, last: 2 });
  }
  return places;
}

export function playerPlacements(db, playerId) {
  const teams = db.prepare(`WITH legacy AS (${legacyMembersSql(db)}), rosters AS (
      SELECT t.SeasonId,t.ExternalTeamId TeamId,t.TeamName,'signup' Source
      FROM TeamRosterPlayers r JOIN SeasonTeams t USING(TeamSubmissionId)
      WHERE r.PlayerId=@player AND t.ExternalTeamId>0
      UNION ALL
      SELECT SeasonId,TeamId,NULL,Source FROM legacy WHERE PlayerId=@player
    )
    SELECT s.ExternalLeagueId LeagueId,s.LeagueName,s.Status,s.ChampionTeamId,o.TeamId,o.Source,
      COALESCE(n.DisplayName,o.TeamName,t.TeamName,'Team '||o.TeamId) TeamName,
      EXISTS (SELECT 1 FROM LeagueQualificationStages q,json_each(q.ResultsJson,'$.teams') entry
        WHERE q.LeagueId=s.ExternalLeagueId AND q.FinalizedAtUtc IS NOT NULL
          AND json_extract(entry.value,'$.TeamId')=o.TeamId
          AND json_extract(entry.value,'$.Qualification')='eliminated') MissedPlayoffs
    FROM rosters o JOIN LeagueSeasons s USING(SeasonId)
    JOIN PlayoffBracket b ON b.LeagueId=s.ExternalLeagueId AND b.PlayoffStructure IS NOT NULL
    LEFT JOIN LeagueTeamNames n ON n.LeagueId=s.ExternalLeagueId AND n.TeamId=o.TeamId
    LEFT JOIN TeamInfo t ON t.TeamId=o.TeamId
    WHERE s.Status IN ('active','ended') AND EXISTS (
      SELECT 1 FROM MatchLeague l JOIN MatchTeamPlayer p USING(MatchId)
      WHERE l.LeagueId=s.ExternalLeagueId AND p.TeamId=o.TeamId AND p.PlayerId=@player)
    ORDER BY s.ExternalLeagueId DESC`).all({ player: playerId });

  const rows = [];
  for (const { LeagueId, LeagueName, TeamId, TeamName, Source, Status, ChampionTeamId, MissedPlayoffs } of teams) {
    const row = { LeagueId, LeagueName, TeamId, TeamName };
    if (Source === 'generated') row.estimatedRoster = true;
    if (MissedPlayoffs) {
      rows.push({ ...row, status: 'did_not_qualify' });
      continue;
    }
    const official = readPlayoffBracket(db, LeagueId);
    const place = playoffPlacements(official, Status === 'ended' ? ChampionTeamId : null).get(TeamId);
    if (place) rows.push({ ...row, status: 'placed', ...place });
    else if (Status === 'active' && playoffMatches(official.playoffBracket).some(game =>
      Number(game.team1Id) === TeamId || Number(game.team2Id) === TeamId)) {
      rows.push({ ...row, status: 'in_progress' });
    }
  }
  return rows;
}
