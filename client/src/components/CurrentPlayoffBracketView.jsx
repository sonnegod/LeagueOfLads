import {useEffect,useState} from 'react';
import useMatchResultsRevision from '../hooks/useMatchResultsRevision';
import PlayoffBracketBoard,{PlayoffTeamSearch} from './PlayoffBracketBoard';
import BracketChallenge from './BracketChallenge';

export default function CurrentPlayoffBracketView({leagueId}) {
  const [data,setData]=useState(null),[error,setError]=useState('');
  const [view,setView]=useState('official');
  const [teamSearch,setTeamSearch]=useState('');
  const revision=useMatchResultsRevision();
  useEffect(()=>{
    const controller=new AbortController();
    fetch(`/api/getCurrentBracket${leagueId?`?leagueId=${leagueId}`:''}`,{signal:controller.signal,cache:'no-store'})
      .then(async response=>{const value=await response.json();if(!response.ok)throw Error(value.error||'Unable to load playoffs.');return value;})
      .then(value=>{setData(value);setError('');}).catch(cause=>{if(!controller.signal.aborted)setError(cause.message);});
    return()=>controller.abort();
  },[leagueId,revision]);
  return <div className="current-playoff-bracket">
    <div className="playoff-view-tabs ui-tabs" role="group" aria-label="Playoff views">
      <button type="button" className="ui-tab" aria-pressed={view==='official'} onClick={()=>setView('official')}>Official bracket</button>
      <button type="button" className="ui-tab" aria-pressed={view==='challenge'} onClick={()=>setView('challenge')}>Bracket Challenge</button>
    </div>
    {view==='challenge'?<BracketChallenge leagueId={leagueId} resultsRevision={revision} roundDueDates={data?.playoffBracket?.roundDueDates}/>:<>
    {data?.playoffBracket&&<PlayoffTeamSearch value={teamSearch} onChange={setTeamSearch}/>}
    {error&&<p role="alert" className="playoff-error">{error}</p>}
    {!data&&!error&&<p role="status">Loading playoffs…</p>}
    {data?.playoffBracket?<PlayoffBracketBoard bracket={data.playoffBracket} matchDetails={data.matchDetails} teamSearch={teamSearch}/>
      :data&&<p className="playoff-empty">The playoff bracket will appear once the starting matchups are published.</p>}
    </>}
  </div>;
}
