import {useEffect,useState} from 'react';
import TieBreakerTable,{TieBreakerMatrix} from './TieBreakerTable';
import UpperBracketTable from './UpperBracketTable';
import LowerBracketTable from './LowerBracketTable';
import EliminatedBracketTable from './EliminatedBracketTable';
import TiebreakerInfo from './TiebreakerInfo';
import LeaderboardWorkspace from './LeaderboardWorkspace';
import './TieBreakerView.css';

function QualifierTables({upper=[],lower=[],eliminated=[]}) {
  return <div className="tiebreaker-brackets">
    <UpperBracketTable teams={upper}/><LowerBracketTable teams={lower}/><EliminatedBracketTable teams={eliminated}/>
  </div>;
}

function TiebreakerBoards({data,leagueId}) {
  const pools=data.tiebreakerPools||[];
  const hasPools=pools.length>0;
  const boards=hasPools?pools:[{id:'legacy',name:'Tiebreaker standings',teams:data.tiebreakerTeams||[]}];
  return <LeaderboardWorkspace items={boards} getId={pool=>pool.id}
    renderCard={(pool,{headingId,compact,expanded,matrixId,toggle})=><>
        <header className="leaderboard-group-heading">
          <h3 id={headingId} className="tiebreaker-pool-title">
            <span>{pool.name}</span>{hasPools&&<TiebreakerInfo pool={pool}/>}
          </h3>
          <div className="leaderboard-heading-actions">
            <span className="leaderboard-team-count">{pool.teams.length} teams</span>
            {pool.teams.length>1&&<button type="button" className="leaderboard-matrix-toggle" aria-expanded={expanded}
              aria-controls={compact?matrixId:undefined} onClick={toggle}>
              {expanded?'Hide H2H Matrix':'Show H2H Matrix'}
            </button>}
          </div>
        </header>
        {hasPools&&<div className="tiebreaker-rules">
          <p>{[
            `BO${pool.bestOf} round robin`,
            pool.upper>0&&`Top ${pool.upper} to upper bracket`,
            pool.lower>0&&`${pool.upper?'Next':'Top'} ${pool.lower} to lower bracket`,
            pool.eliminated>0&&`${pool.eliminated} eliminated`,
          ].filter(Boolean).join(' · ')}</p>
          <p>{data.finalized?'Final results saved.':
            `${pool.completedPairs??0} of ${pool.totalPairs??pool.teams.length*(pool.teams.length-1)/2} pairings completed. Qualification is confirmed when tiebreakers end.`}</p>
          {!data.finalized&&pool.needsOrder&&!pool.problems?.length&&
            <p>Equal results remain at a qualification cutoff. The final order needs admin confirmation.</p>}
        </div>}
        <TieBreakerTable teams={pool.teams} compact={compact}/>
    </>}
    renderMatrix={pool=><>
      <div className="leaderboard-matrix-heading">
        <div><span className="leaderboard-group-eyebrow">{pool.name}</span><h4>Head to head</h4></div>
        <span>Columns match row numbers</span>
      </div>
      <TieBreakerMatrix teams={pool.teams} leagueId={leagueId} recordedMatches={pool.headToHead} name={pool.name}/>
    </>}/>;
}

export default function TiebreakerView({leagueId}) {
  const [result,setResult]=useState(null);
  useEffect(()=>{
    const controller=new AbortController();let pending=false;
    async function load() {
      if(pending)return;pending=true;
      try {
        const response=await fetch(leagueId?`/api/tiebreakerInfo?leagueId=${encodeURIComponent(leagueId)}`:'/api/tiebreakerInfo',
          {signal:controller.signal,cache:'no-store'});
        const data=await response.json();if(!response.ok)throw Error(data.error||'Could not load tiebreakers');
        if(!controller.signal.aborted)setResult({leagueId,data});
      }catch(error){if(!controller.signal.aborted)setResult(current=>({leagueId,data:current?.leagueId===leagueId?current.data:null,error:error.message}));}
      finally{pending=false;}
    }
    load();const timer=setInterval(()=>{if(document.visibilityState==='visible')load();},15000);
    return()=>{controller.abort();clearInterval(timer);};
  },[leagueId]);
  if(!result||result.leagueId!==leagueId)return <p>Loading tiebreakers...</p>;
  const data=result.data;
  return <div className="tiebreaker-view">
    {result.error&&<p role="alert">{result.error}</p>}
    {data&&<>
      <TiebreakerBoards key={leagueId} data={data} leagueId={leagueId}/>
      <section className="tiebreaker-all-qualifiers">
        {data.tiebreakerPools?.length>0&&<h2>{data.finalized?'All final league qualifiers':'Direct qualifiers from groups'}</h2>}
        <QualifierTables upper={data.upperBracketTeams} lower={data.lowerBracketTeams} eliminated={data.eliminatedTeams}/>
      </section>
    </>}
  </div>;
}
