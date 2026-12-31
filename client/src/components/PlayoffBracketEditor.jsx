import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {generatePlayoffBracket,playoffMatches,playoffLabels,playoffFormat,playoffHasResult,playoffResult,playoffStartingSlots,resolvePlayoffProgression,reversePlayoffDrops,suggestPlayoffSeeding} from '../../../shared/playoffBracket.js';
import PlayoffBracketBoard from './PlayoffBracketBoard';
import BracketChallengeAdmin from './BracketChallengeAdmin';
import {finalFormats} from '../../../shared/fixtureFormats.js';

async function request(path,options={}) {
  const response=await fetch(path,{cache:'no-store',...options});const data=await response.json();
  if(!response.ok)throw Error(data.error||'Unable to load or save playoffs.');return data;
}
const sourceLabel=team=>team?`${team.GroupName||'Group'}${team.GroupRank?` · #${team.GroupRank}`:''}${team.TiebreakerName?` · ${team.TiebreakerName}${team.TiebreakerRank?` #${team.TiebreakerRank}`:''}`:''}`:'';

function MatchEditor({match,detail={},label,published,onApply,onClose}) {
  const [a,setA]=useState(String((match.resultSource==='manual'?match.team1Score:detail.team1Score)??match.team1Score??0)),
    [b,setB]=useState(String((match.resultSource==='manual'?match.team2Score:detail.team2Score)??match.team2Score??0));
  const [bestOf,setBestOf]=useState(String(detail.bestOf||playoffFormat(match)||'')),[error,setError]=useState('');
  const [seriesId,setSeriesId]=useState(String(match.seriesId||'')),[candidates,setCandidates]=useState({loading:true,series:[],error:''});
  const [manual,setManual]=useState(match.resultSource==='manual');
  const panel=useRef(null),recorded=Boolean(detail.seriesId),linked=recorded||Boolean(seriesId);
  useEffect(()=>{panel.current?.querySelector('input:not([disabled]),select:not([disabled]),button')?.focus();},[]);
  useEffect(()=>{
    if(recorded||!published||!match.team1Id||!match.team2Id||!bestOf)return;
    const controller=new AbortController();
    setCandidates({loading:true,series:[],error:''});
    const query=new URLSearchParams({matchId:match.id,team1Id:match.team1Id,team2Id:match.team2Id,bestOf});
    request(`/api/admin/playoffBracket/series?${query}`,{signal:controller.signal})
      .then(value=>setCandidates({loading:false,series:value.series,error:''}))
      .catch(cause=>{if(cause.name!=='AbortError')setCandidates({loading:false,series:[],error:cause.message});});
    return()=>controller.abort();
  },[recorded,published,match.id,match.team1Id,match.team2Id,bestOf]);
  function apply(event) {
    event.preventDefault();const changes={bestOf:Number(bestOf),seriesId:Number(detail.seriesId||seriesId)||null,
      team1Score:Number(a),team2Score:Number(b),resultSource:manual||!linked?'manual':'recorded'};
    changes.seriesStatus=changes.resultSource==='manual'?undefined:recorded?detail.seriesStatus:
      candidates.series.find(item=>String(item.seriesId)===seriesId)?.status||'in_progress';
    if(!finalFormats.includes(changes.bestOf))return setError('Choose the grand-final format.');
    const result=playoffResult({...match,...changes});if(!result.valid)return setError(`Enter a valid BO${changes.bestOf} score.`);
    const problem=onApply(match.id,changes);if(problem)setError(problem);
  }
  return <aside className="playoff-editor-panel" ref={panel} aria-label={`Edit ${label}`} onKeyDown={event=>{if(event.key==='Escape')onClose();}}>
    <div className="playoff-panel-heading"><h3>{label}</h3><button type="button" aria-label="Close match editor" onClick={onClose}>Close</button></div>
    <form onSubmit={apply}>
      <label>Series format{match.bracket==='grand'?<select value={bestOf} disabled={recorded&&Boolean(detail.bestOf)} onChange={event=>{setBestOf(event.target.value);setSeriesId('');}}>
        <option value="">Choose format</option>{finalFormats.map(n=><option key={n} value={n}>BO{n}</option>)}</select>:<strong>BO3 · First to 2 wins</strong>}</label>
      {!recorded&&<>
        <label>Recorded series<select value={seriesId} disabled={!published||!match.team1Id||!match.team2Id||!bestOf||candidates.loading} onChange={event=>{
          const id=event.target.value,chosen=candidates.series.find(item=>String(item.seriesId)===id);setSeriesId(id);setManual(false);setError('');
          setA(String(chosen?.team1Score??match.team1Score??0));setB(String(chosen?.team2Score??match.team2Score??0));
        }}>
          <option value="">{candidates.loading&&published?'Loading series…':'Enter scores manually'}</option>
          {candidates.series.map(item=><option key={item.seriesId} value={item.seriesId}>#{item.seriesId} · {item.date} · {item.team1Score}–{item.team2Score}{item.correctsStage?' · Correct playoff stage':''}</option>)}
        </select></label>
        {!published?<p>Save the bracket to attach a recorded series.</p>:!match.team1Id||!match.team2Id?<p>Both teams must be known before attaching a series.</p>:candidates.error?<p role="alert" className="playoff-error">{candidates.error}</p>:!candidates.loading&&!candidates.series.length&&<p>No matching playoff series available.</p>}
      </>}
      <div className="playoff-edit-scores">{[[1,a,setA],[2,b,setB]].map(([slot,value,setValue])=><label key={slot}><span title={match[`team${slot}Name`]||'Awaiting team'}>{match[`team${slot}Name`]||'Awaiting team'}</span>
        <input aria-label={`Team ${slot} score`} type="number" min="0" max={Math.ceil(Number(bestOf)/2)} step="1" required value={value} disabled={!match.team1Id||!match.team2Id} onChange={event=>{setValue(event.target.value);setManual(true);}}/></label>)}</div>
      {linked&&<p>You can edit these scores while keeping the series attached. Manual scores stay in place when recorded results update.</p>}
      {bestOf&&<p>The first team to {Math.ceil(Number(bestOf)/2)} wins takes the series.</p>}
      {detail.kickoff&&<p>Scheduled: {new Date(detail.kickoff).toLocaleString('en-US',{timeZone:'America/New_York'})} NY. Edit scheduling under League → Match.</p>}
      {(detail.seriesId||seriesId)&&<Link to={`/series/${detail.seriesId||seriesId}`}>View recorded series</Link>}
      {error&&<p role="alert" className="playoff-error">{error}</p>}
      <button type="submit" className="ui-button-primary">Apply changes</button>
    </form>
  </aside>;
}

export default function PlayoffBracketEditor() {
  const [data,setData]=useState(null),[bracket,setBracket]=useState(null),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [saving,setSaving]=useState(false),[attempt,setAttempt]=useState(0),[selectedId,setSelectedId]=useState(null),[newResults,setNewResults]=useState(false);
  const editing=useRef(false),generation=useRef(0);
  const dirty=Boolean(bracket)&&JSON.stringify(bracket)!==JSON.stringify(data?.playoffBracket);
  useEffect(()=>{editing.current=dirty||Boolean(selectedId);},[dirty,selectedId]);
  useEffect(()=>{
    let disposed=false,controller;
    async function load(force=false) {
      controller?.abort();controller=new AbortController();
      const requestGeneration=++generation.current;
      try {
        const value=await request('/api/admin/playoffBracket',{signal:controller.signal});if(disposed||requestGeneration!==generation.current)return;
        if(!force&&editing.current){setNewResults(true);return;}
        let initial=value.playoffBracket;
        if(!initial&&value.result?.length) {
          initial=generatePlayoffBracket(value.result);
          initial.grandFinals.forEach(match=>{match.bestOf=value.grandFinalDefault||3;});
        }
        setData(value);setBracket(initial);setError('');setNewResults(false);setSelectedId(null);
      }catch(cause){if(!disposed&&cause.name!=='AbortError')setError(cause.message);}
    }
    function changed(){if(editing.current)setNewResults(true);else load();}
    load(true);window.addEventListener('league-results:changed',changed);
    return()=>{disposed=true;controller?.abort();window.removeEventListener('league-results:changed',changed);};
  },[attempt]);
  const teams=data?.result||[],matches=playoffMatches(bracket),labels=playoffLabels(bracket);
  const started=matches.some(match=>playoffHasResult(match)||data?.matchDetails?.[match.id]?.seriesId);
  const seedingLocked=started||Boolean(data?.challenge);
  const selected=matches.find(match=>match.id===selectedId);
  const draftDetails={...data?.matchDetails};
  for(const match of matches)if(match.resultSource==='manual'||match.seriesId&&Number(match.seriesId)!==Number(data?.matchDetails?.[match.id]?.seriesId))
    draftDetails[match.id]={...draftDetails[match.id],seriesId:match.seriesId||draftDetails[match.id]?.seriesId,
      team1Score:match.team1Score,team2Score:match.team2Score,bestOf:match.bestOf,seriesStatus:match.seriesStatus};
  function apply(matchId,changes) {
    const next=structuredClone(bracket),match=playoffMatches(next).find(item=>item.id===matchId);Object.assign(match,changes);
    const resolved=resolvePlayoffProgression(next);if(resolved.errors.length)return resolved.errors[0];
    setBracket(resolved.bracket);setSelectedId(null);setError('');setMessage('');return null;
  }
  function assign(matchId,slot,value) {
    const next=structuredClone(bracket),match=playoffMatches(next).find(item=>item.id===matchId),old=match[`team${slot}Id`],id=Number(value)||null;
    const put=(target,position,teamId)=>{const team=teams.find(item=>item.TeamId===teamId);target[`team${position}Id`]=teamId;
      target[`team${position}Name`]=team?.TeamName||null;target[`team${position}Seed`]=team?.Seed||null;};
    if(id)for(const {match:target,slot:position} of playoffStartingSlots(next)) {
      if(Number(target[`team${position}Id`])===id)put(target,position,old);
    }
    put(match,slot,id);const resolved=resolvePlayoffProgression(next);
    if(resolved.errors.length)return setError(resolved.errors[0]);setBracket(resolved.bracket);setMessage('');
  }
  function changeDueDate(round,date) {
    setBracket(previous=>{
      const roundDueDates={...previous.roundDueDates};
      if(date)roundDueDates[round]=date;
      else delete roundDueDates[round];
      return {...previous,roundDueDates};
    });
    setMessage('');
    setError('');
  }
  async function save() {
    generation.current++;setSaving(true);setError('');setMessage('');
    try {
      const value=await request('/api/admin/saveBracket',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({bracketData:bracket,revision:data.revision})});
      setData(value);setBracket(value.playoffBracket);setNewResults(false);setSelectedId(null);setMessage('Playoff bracket saved.');
    }catch(cause){setError(cause.message);}finally{setSaving(false);}
  }
  const slots=playoffStartingSlots(bracket);
  const assigned=slots.filter(({match,slot})=>match[`team${slot}Id`]).length;
  const drops=matches.filter(match=>match.loserTo);
  const ready=Boolean(bracket)&&assigned===teams.length&&teams.length>0&&bracket.grandFinals.every(match=>finalFormats.includes(playoffFormat(match)));
  return <div className="playoff-bracket-editor">
    <div className="playoff-editor-toolbar"><div><button type="button" className="ui-button-primary" disabled={saving||!dirty||!ready||Boolean(selected)} onClick={save}>{saving?'Saving…':data?.playoffBracket?'Save bracket':'Publish bracket'}</button>
      <button type="button" disabled={saving} onClick={()=>{setMessage('');setAttempt(n=>n+1);}}>Reload latest bracket</button></div>
      <small>{selected?'Apply or close the match editor before saving.':dirty?'Unsaved changes':'All changes saved'}</small></div>
    {error&&<p role="alert" className="playoff-error">{error}</p>}{message&&<p role="status" className="playoff-message">{message}</p>}
    {newResults&&<p role="status" className="playoff-notice">New results are available. Your edits are kept; reload the latest bracket before saving if it has changed.</p>}
    {!data&&!error&&<p role="status">Loading playoff teams…</p>}
    {data&&!bracket&&<p className="playoff-empty">Qualified teams will appear here after group and tiebreaker results are finalized.</p>}
    {data?.playoffBracket&&<BracketChallengeAdmin key={data.leagueId} data={data} started={started}
      disabled={dirty||saving||Boolean(selected)||newResults} onChange={challenge=>setData(current=>({...current,challenge}))}/>}
    {bracket&&<>
      <details className="playoff-starting-teams" open={!data.playoffBracket}>
        <summary>Starting teams <span>{assigned} / {teams.length} assigned{seedingLocked?' · Seeding locked':''}</span></summary>
        <div className="playoff-setup-content">
          <div className="playoff-panel-heading">
            <p aria-live="polite"><strong>{matches.length} series · {bracket.upperBracket.length} upper rounds · {bracket.lowerBracket.length} lower rounds</strong><br/>
              Upper losses move to {drops.map(match=>labels.get(match.id)+' → '+labels.get(match.loserTo)).join(' · ')}</p>
            {!data.playoffBracket&&bracket.upperBracket.some(round=>round.matches.length>1)&&
              <button type="button" disabled={seedingLocked||saving||Boolean(selected)} onClick={()=>{
                setBracket(reversePlayoffDrops(bracket));setMessage('Reversed the order of upper losses in each round. Review the paths before publishing.');
              }}>Reverse drop order</button>}
          </div>
          <div className="playoff-panel-heading"><p>{seedingLocked?'The starting matchups are fixed.':"Suggest matchups from the saved seed order, then select teams to swap starting slots."}</p>
          <button type="button" disabled={seedingLocked||saving} onClick={()=>{setBracket(suggestPlayoffSeeding(bracket,teams));setMessage('Suggested matchups filled. Review them before publishing.');}}>Suggest matchups</button></div>
          <div className="playoff-pools">{[['upper','Upper bracket'],['lower','Lower bracket']].map(([pool,title])=><section key={pool} className={`playoff-pool ${pool}`}><h4>{title} · {teams.filter(team=>team.Bracket===pool).length} teams</h4>
            {pool==='lower'&&!teams.some(team=>team.Bracket===pool)&&<small>All teams start in the upper bracket.</small>}
            {slots.filter(({match})=>match.bracket===pool).map(({match,slot})=>{
              const team=teams.find(item=>item.TeamId===Number(match[`team${slot}Id`]));
              return <label className="playoff-starting-slot" key={`${match.id}:${slot}`}><span>{labels.get(match.id)} · {slot}</span>
                <select aria-label={`${labels.get(match.id)} team ${slot}`} value={match[`team${slot}Id`]||''} disabled={seedingLocked||saving} onChange={event=>assign(match.id,slot,event.target.value)}>
                  <option value="">Select team</option>{teams.filter(item=>item.Bracket===pool).map(item=><option key={item.TeamId} value={item.TeamId}>#{item.Seed} · {String(item.TeamName)}</option>)}</select>
                {(team||match.round>1)&&<small>{[match.round>1&&`Bye to round ${match.round}`,sourceLabel(team)].filter(Boolean).join(' · ')}</small>}</label>;
            })}</section>)}</div>
        </div>
      </details>
      <div className={`playoff-editor-layout${selected?' has-selection':''}`}>
        {selected&&<MatchEditor key={selected.id} match={selected} detail={data.matchDetails?.[selected.id]} published={Boolean(data.playoffBracket)} label={labels.get(selected.id)} onApply={apply} onClose={()=>setSelectedId(null)}/>}
        <PlayoffBracketBoard bracket={bracket} matchDetails={draftDetails} onSelect={saving?undefined:setSelectedId}
          onDueDateChange={saving?undefined:changeDueDate} selectedId={selectedId} swipeable={false}/>
      </div>
    </>}
  </div>;
}
