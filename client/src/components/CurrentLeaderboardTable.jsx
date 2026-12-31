import {useEffect,useState} from 'react';
import useMatchResultsRevision from '../hooks/useMatchResultsRevision';
import {normalizeLeagueRules} from '../../../config/leagueRules.js';
import TiebreakerInfo from './TiebreakerInfo';
import LeagueTeamRosterPreview from './LeagueTeamRosterPreview';
import LeagueH2HMatrix from './LeagueH2HMatrix';
import LeaderboardWorkspace from './LeaderboardWorkspace';
import {useReport} from './PerformanceUI';
import {qualificationStyle} from '../utils/qualificationStyle';
import '../styles/qualification.css';

const qualificationKey=[
  ['upper','UB','Upper bracket'],
  ['tiebreaker-upper','UB Tiebreaker','Upper bracket tiebreaker'],
  ['lower','LB','Lower bracket'],
  ['tiebreaker-lower','LB Tiebreaker','Lower bracket tiebreaker'],
  ['eliminated','ELIM','Eliminated'],
];

const groupName=group=>group.GroupName||`Group ${group.GroupId}`;
const groupId=group=>group.GroupId;

export default function CurrentLeaderboardTable({leagueId}) {
  const resultsRevision=useMatchResultsRevision();
  const [groups,setGroups]=useState([]);
  const [loading,setLoading]=useState(true);
  const [rostersRequested,setRostersRequested]=useState(false);
  const rosterReport=useReport(rostersRequested&&leagueId?`/api/leagues/${leagueId}/teamRosters`:null);
  const rosters=new Map((rosterReport.data?.groups||[]).flatMap(group=>group.teams).map(team=>[teamKey(team),team]));

  useEffect(() => {
    async function fetchMatches() {
      try {
        const url = leagueId
          ? `/api/currentLeaderboard?leagueId=${leagueId}`
          : '/api/currentLeaderboard';
        const res = await fetch(url);
        const data = await res.json();
        setGroups(data || []);
      } catch (err) {
        console.error(err);
        setGroups([]);
      } finally {
        setLoading(false);
      }
    }
    fetchMatches();
  }, [leagueId,resultsRevision]);

  function renderCard(group,{headingId,compact,expanded,matrixId,toggle}) {
    const pools=normalizeLeagueRules(group.rules||{}).QualificationPlan?.tiebreakers||[];
    return <>
      <div className="leaderboard-group-heading">
        <div><h3 id={headingId}>{groupName(group)}</h3></div>
        <div className="leaderboard-heading-actions">
          <span className="leaderboard-team-count">{group.groupTeams.length} teams</span>
          <button type="button" className="leaderboard-matrix-toggle" aria-expanded={expanded}
            aria-controls={compact?matrixId:undefined} onClick={toggle}>
            {expanded?'Hide H2H Matrix':'Show H2H Matrix'}
          </button>
        </div>
      </div>
      <table className="leaderboard-standings">
        <thead><tr>
          <th scope="col">Team</th>
          <th scope="col" title="Wins" aria-label="Wins">{compact?'W':'Wins'}</th>
          <th scope="col" title="Losses" aria-label="Losses">{compact?'L':'Losses'}</th>
          <th scope="col" title="Neustadtl" aria-label="Neustadtl">{compact?'N':'Neustadtl'}</th>
        </tr></thead>
        <tbody>{group.groupTeams.map(team=>{
          const pool=pools.find(pool=>pool.id===team.TiebreakerId);
          const kind=qualificationStyle(team.Qualification,pool);
          return <tr key={teamKey(team)}
            className={team.Qualification?`leaderboard-qualification-${kind} qualification-${kind}`:undefined}>
            <th scope="row">
              <LeagueTeamRosterPreview leagueId={leagueId} team={team} roster={rosters.get(teamKey(team))} report={rosterReport}
                onRequest={()=>setRostersRequested(true)}/>
              {team.TiebreakerName&&<small className="leaderboard-tiebreaker-name"><span>{team.TiebreakerName}</span>
                {pool&&<TiebreakerInfo pool={pool}/>}</small>}
            </th>
            <td>{team.Wins}</td><td>{team.Losses}</td><td>{team.Score}</td>
          </tr>;
        })}</tbody>
      </table>
    </>;
  }

  return <LeaderboardWorkspace items={groups} getId={groupId} loading={loading}
    renderCard={renderCard}
    renderKey={keyNode=>groups.length>0&&<ul ref={keyNode} className="leaderboard-qualification-key" aria-label="Group qualification color key">
      {qualificationKey.map(([kind,label,description])=><li key={kind} className={`qualification-${kind}`}>
        <span className="leaderboard-qualification-swatch" aria-hidden="true"/>
        <abbr title={description}>{label}</abbr>
      </li>)}
    </ul>}
    renderMatrix={group=><>
      <div className="leaderboard-matrix-heading">
        <div><span className="leaderboard-group-eyebrow">{groupName(group)}</span><h4>Head to head</h4></div>
        <span>Columns match row numbers</span>
      </div>
      <LeagueH2HMatrix teams={group.groupTeams} matches={group.groupH2H} name={groupName(group)}/>
    </>}/>;
}

function teamKey(team) {
  return team.EntryId == null ? `team:${team.TeamId}` : `entry:${team.EntryId}`;
}
