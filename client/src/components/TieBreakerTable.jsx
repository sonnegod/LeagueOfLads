import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import LeagueH2HMatrix from './LeagueH2HMatrix';
import './CurrentLeaderboardTable.css';
import '../styles/qualification.css';

const qualificationKey=[
  ['upper','UB','Upper bracket'],
  ['lower','LB','Lower bracket'],
  ['eliminated','ELIM','Eliminated'],
];

export default function TieBreakerTable({teams,compact=false}) {
  if(!teams.length)return <p className="tiebreaker-note">No tiebreaker teams available.</p>;
  const outcomes=new Set(teams.map(team=>team.Qualification));
  const legend=qualificationKey.filter(([kind])=>outcomes.has(kind));
  return <>
    <table className="leaderboard-standings">
      <thead><tr>
        <th scope="col">Team</th>
        <th scope="col" title="Series wins" aria-label="Wins">{compact?'W':'Wins'}</th>
        <th scope="col" title="Series losses" aria-label="Losses">{compact?'L':'Losses'}</th>
        <th scope="col" title="Neustadtl" aria-label="Neustadtl">{compact?'N':'Neustadtl'}</th>
      </tr></thead>
      <tbody>{teams.map(team=>{
        const kind=qualificationKey.find(([kind])=>kind===team.Qualification)?.[0];
        return <tr key={team.TeamId} className={kind?`leaderboard-qualification-${kind} qualification-${kind}`:undefined}>
          <th scope="row"><Link to={`/team/${team.TeamId}`}>{team.TeamName}</Link></th>
          <td>{team.SeriesWins??'—'}</td><td>{team.SeriesLosses??'—'}</td><td>{team.Neustadtl??'—'}</td>
        </tr>;
      })}</tbody>
    </table>
    {legend.length>0&&<ul className="leaderboard-qualification-key tiebreaker-qualification-key" aria-label="Tiebreaker qualification color key">
      {legend.map(([kind,label,description])=><li key={kind} className={`qualification-${kind}`}>
        <span className="leaderboard-qualification-swatch" aria-hidden="true"/>
        <abbr title={description}>{label}</abbr>
      </li>)}
    </ul>}
  </>;
}

export function TieBreakerMatrix({teams,leagueId,recordedMatches,name}) {
  const [legacy,setLegacy]=useState(null);
  useEffect(()=>{
    if(recordedMatches!=null)return;
    const controller=new AbortController();
    const url=leagueId?`/api/tiebreakerMatches?leagueId=${encodeURIComponent(leagueId)}`:'/api/tiebreakerMatches';
    async function load() {
      try {
        const response=await fetch(url,{signal:controller.signal});
        if(!response.ok)throw Error('Could not load head-to-head results.');
        const matches=await response.json();
        if(!controller.signal.aborted)setLegacy({matches});
      }catch(error){
        if(!controller.signal.aborted)setLegacy({error:error.message});
      }
    }
    load();
    return()=>controller.abort();
  },[leagueId,recordedMatches]);

  if(recordedMatches==null&&legacy?.error)return <p role="alert">{legacy.error}</p>;
  const matches=recordedMatches??legacy?.matches;
  if(!matches)return <p role="status">Loading head-to-head results…</p>;
  return <LeagueH2HMatrix teams={teams} matches={matches} name={name}/>;
}
