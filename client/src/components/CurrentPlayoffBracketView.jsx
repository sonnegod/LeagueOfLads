import {useEffect,useState} from 'react';
import {List,Maximize2} from 'lucide-react';
import useMatchResultsRevision from '../hooks/useMatchResultsRevision';
import PlayoffBracketBoard,{PlayoffTeamSearch} from './PlayoffBracketBoard';
import BracketChallenge from './BracketChallenge';
import DashboardDialog from './DashboardDialog';

const showBracketViewControls=false;

export default function CurrentPlayoffBracketView({leagueId}) {
  const [data,setData]=useState(null),[error,setError]=useState('');
  const [view,setView]=useState('official');
  const [showDetails,setShowDetails]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const [teamSearch,setTeamSearch]=useState('');
  const revision=useMatchResultsRevision();
  useEffect(()=>{
    const controller=new AbortController();
    fetch(`/api/getCurrentBracket${leagueId?`?leagueId=${leagueId}`:''}`,{signal:controller.signal,cache:'no-store'})
      .then(async response=>{const value=await response.json();if(!response.ok)throw Error(value.error||'Unable to load playoffs.');return value;})
      .then(value=>{setData(value);setError('');}).catch(cause=>{if(!controller.signal.aborted)setError(cause.message);});
    return()=>controller.abort();
  },[leagueId,revision]);
  const board=data?.playoffBracket&&<PlayoffBracketBoard highlightPaths compact={!showDetails} bracket={data.playoffBracket}
    matchDetails={data.matchDetails} teamSearch={teamSearch}/>;
  const tools=board&&<div className="playoff-view-tools">
    <PlayoffTeamSearch value={teamSearch} onChange={setTeamSearch}/>
    {showBracketViewControls&&<>
      <button type="button" aria-pressed={showDetails} onClick={()=>setShowDetails(value=>!value)}>
        <List size={15} aria-hidden="true"/> Details
      </button>
      <button type="button" aria-haspopup="dialog" title="Expand bracket" aria-label="Expand bracket" onClick={()=>setExpanded(true)}>
        <Maximize2 size={15} aria-hidden="true"/>
      </button>
    </>}
  </div>;
  return <div className="current-playoff-bracket">
    {data?.playoffBracket?.source === 'legacy-sheet' ? <h3>Archived playoffs</h3> :
    <div className="playoff-view-tabs ui-tabs" role="group" aria-label="Playoff views">
      <button type="button" className="ui-tab" aria-pressed={view==='official'} onClick={()=>setView('official')}>Official bracket</button>
      <button type="button" className="ui-tab" aria-pressed={view==='challenge'} onClick={()=>setView('challenge')}>Bracket Challenge</button>
    </div>}
    {view==='challenge' && data?.playoffBracket?.source !== 'legacy-sheet' ? <BracketChallenge leagueId={leagueId} resultsRevision={revision} roundDueDates={data?.playoffBracket?.roundDueDates}/>:<>
    {tools}
    {error&&<p role="alert" className="playoff-error">{error}</p>}
    {!data&&!error&&<p role="status">Loading playoffs…</p>}
    {board||data&&<p className="playoff-empty">The playoff bracket will appear once the starting matchups are published.</p>}
    {expanded&&<DashboardDialog title="Official bracket" onClose={()=>setExpanded(false)}>
      {tools}
      {board}
    </DashboardDialog>}
    </>}
  </div>;
}
