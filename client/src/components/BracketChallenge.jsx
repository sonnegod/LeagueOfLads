import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ChevronRight,LogIn,Save} from 'lucide-react';
import {playoffSlotLabel} from '../../../shared/playoffBracket.js';
import {projectChallengePicks} from '../../../shared/bracketChallenge.js';
import {useAuth} from '../context/AuthContext';
import PlayoffBracketBoard,{PlayoffTeamSearch} from './PlayoffBracketBoard';
import './BracketChallenge.css';

const easternDeadline=value=>new Intl.DateTimeFormat('en-US',{
  timeZone:'America/New_York',month:'short',day:'numeric',year:'numeric',
  hour:'numeric',minute:'2-digit',timeZoneName:'short',
}).format(new Date(value));

async function request(url,options) {
  const response=await fetch(url,{cache:'no-store',...options});
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'Unable to load the Bracket Challenge.');
  return data;
}

export default function BracketChallenge({leagueId,resultsRevision,roundDueDates}) {
  const {user,loading}=useAuth();
  if(loading)return <p role="status">Loading Bracket Challenge…</p>;
  if(!leagueId)return <p className="playoff-empty">No Bracket Challenge is available.</p>;
  return <Challenge key={`${leagueId}:${user?.accountId||'guest'}`} leagueId={leagueId} user={user}
    resultsRevision={resultsRevision} roundDueDates={roundDueDates}/>;
}

function PredictedSeries({bracket,match,label,actual,onPick,busy}) {
  const {teams,winner}=match;
  const ready=teams.every(Boolean);
  const correct=actual&&actual.teamId===winner?.id;
  let status=onPick?'Pick a winner':'No pick';
  let statusClass='';
  if(!ready)status='Awaiting teams';
  if(winner)status='Picked';
  if(actual&&winner) {
    status=correct?`+${actual.points} ${actual.points===1?'point':'points'}`:'0 points';
    statusClass=correct?'status-complete':'challenge-miss';
  }
  return <>
    <div className="playoff-match-heading" tabIndex={onPick&&ready?undefined:0}>
      <strong>{label}</strong>
      <span className={`playoff-status ${statusClass}`}>{status}</span>
    </div>
    {teams.map((team,index)=>{
      const source=playoffSlotLabel(bracket,match.id,index+1);
      const picked=Boolean(team&&team.id===winner?.id);
      const className=`playoff-team challenge-team${picked?' is-picked':''}${picked&&actual&&!correct?' is-incorrect':''}`;
      const content=<>
        <span className="playoff-team-copy">
          <span className="playoff-team-name">
            {team?.seed&&<span className="playoff-seed">{team.seed}</span>}
            {team?<span className="challenge-team-name" title={source==='Select team'?team.name:`${team.name} · ${source}`}>{team.name}</span>
              :<span className="playoff-placeholder">{source}</span>}
          </span>
        </span>
        {picked&&<strong className="playoff-score" aria-label="Picked">{actual&&!correct?'×':'✓'}</strong>}
      </>;
      if(!onPick||!ready)return <div key={index} className={className}>{content}</div>;
      return <button key={index} type="button" className={className} disabled={busy}
        aria-label={`Pick ${team.name} to win ${label}`} aria-pressed={picked}
        onClick={()=>onPick(match.id,team.id)}>{content}</button>;
    })}
  </>;
}

function Challenge({leagueId,user,resultsRevision,roundDueDates}) {
  const [data,setData]=useState(null),[draft,setDraft]=useState(null),[entry,setEntry]=useState(null);
  const [view,setView]=useState('mine');
  const [teamSearch,setTeamSearch]=useState('');
  const [busy,setBusy]=useState(false);
  const [loadError,setLoadError]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const entryPanel=useRef(null);
  const path=`/api/playoffChallenge/${leagueId}`;
  const locked=Boolean(data?.challenge?.lockedAt);
  const editableIds=data?.challenge?.editableMatchIds;
  const correctionsOpen=Boolean(editableIds?.length);
  useEffect(()=>{
    const controller=new AbortController();
    let pending=false;
    async function refresh() {
      if(pending)return;
      pending=true;
      try {
        const value=await request(path,{signal:controller.signal});
        if(controller.signal.aborted)return;
        setData(previous=>previous?.own&&previous.own.revision>(value.own?.revision??0)
          ?{...value,own:previous.own}:value);
        setLoadError('');
      } catch(cause) {
        if(!controller.signal.aborted)setLoadError(cause.message);
      } finally {pending=false;}
    }
    refresh();
    const timer=locked&&!correctionsOpen?null:window.setInterval(refresh,15000);
    return()=>{controller.abort();window.clearInterval(timer);};
  },[path,resultsRevision,locked,correctionsOpen]);
  useEffect(()=>{
    if(!entry)return;
    entryPanel.current?.focus({preventScroll:true});
    entryPanel.current?.scrollIntoView({block:'nearest'});
  },[entry]);
  if(!data)return loadError?<p role="alert" className="playoff-error">{loadError}</p>:<p role="status">Loading Bracket Challenge…</p>;
  if(!data.challenge)return <p className="playoff-empty">The Bracket Challenge opens once a league admin publishes the official bracket and opens entries.</p>;
  const signedIn=Boolean(user);
  const hasBracket=!locked||Boolean(data.own);
  const standings=view==='standings'||!hasBracket;
  const editable=signedIn&&!standings&&(!locked||(correctionsOpen&&Boolean(data.own)));
  const viewing=standings?entry:data.own;
  const score=data.standings?.find(row=>row.id===viewing?.id);
  const revision=draft?.revision??data.own?.revision??0;
  const choices=editable&&draft?draft.picks:viewing?.picks;
  const {matches,picks}=projectChallengePicks(data.bracket,choices);
  const bracket=data.bracket;
  const predictions=Object.fromEntries(matches.map(match=>[match.id,match]));
  const champion=predictions[bracket.grandFinals[0].id]?.winner;
  const count=Object.keys(picks).length;
  const missing=editableIds?.filter(id=>!picks[id]).length;
  const rules=<div className="challenge-info">
    <p>{correctionsOpen?'The semifinal drops switched sides. Existing entrants can revise LB11–LB14 and the grand final until LB11 or LB12 starts or an admin closes edits.'
      :locked?<time dateTime={data.challenge.lockedAt}>Locked {easternDeadline(data.challenge.lockedAt)}</time>
      :'Entries close when the first playoff game starts or an admin closes them.'}</p>
    <p>1 point per winner · 3 for the grand final{locked?` · ${data.entryCount} entries`:''}</p>
  </div>;
  function pick(matchId,teamId) {
    if(picks[matchId]===teamId)return;
    const changed=projectChallengePicks(data.bracket,{...picks,[matchId]:teamId});
    setDraft({picks:changed.picks,revision});
    setError('');
    setNotice(changed.matches.some(match=>match.id!==matchId&&picks[match.id]&&!match.winner)
      ?'Some later picks were cleared because those teams can no longer reach the series.':'');
  }
  async function save() {
    setBusy(true);setError('');setNotice('');
    try {
      const value=await request(`${path}/entry`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({picks,revision})});
      setData(previous=>({...previous,own:value.own}));
      setDraft(null);setNotice('Bracket saved.');
    } catch(cause) {setError(cause.message);}
    finally {setBusy(false);}
  }
  function switchView(next) {
    setView(next);
    setEntry(null);
    setError('');
  }
  async function viewEntry(row) {
    if(row.id===data.own?.id)return switchView('mine');
    setBusy(true);setError('');
    try {
      const {entry:value}=await request(`${path}?entryId=${row.id}`);
      setEntry(value);
    } catch(cause) {setError(cause.message);}
    finally {setBusy(false);}
  }
  return <>
    {hasBracket&&<div className="ui-tabs challenge-tabs" role="group" aria-label="Bracket Challenge views">
      <button type="button" className="ui-tab" aria-pressed={!standings} disabled={busy}
        onClick={()=>switchView('mine')}>{signedIn?'My bracket':'Bracket'}</button>
      <button type="button" className="ui-tab" aria-pressed={standings} disabled={busy}
        onClick={()=>switchView('standings')}>Standings</button>
    </div>}
    {(!standings||entry)&&<div className="playoff-view-tools challenge-search">
      <PlayoffTeamSearch value={teamSearch} onChange={setTeamSearch}/>
    </div>}
    {standings&&entry&&<button type="button" className="challenge-action" onClick={()=>switchView('standings')}>
      <ArrowLeft size={15} aria-hidden="true"/> Back to standings
    </button>}
    {editable&&<div className="challenge-save">
      <span aria-live="polite">{correctionsOpen?`${editableIds.length-missing} / ${editableIds.length} reopened picks`:`${count} / ${matches.length} picks`}</span>
      <button type="button" className="challenge-action ui-button-primary" disabled={busy||!draft||!count} onClick={save}>
        <Save size={15} aria-hidden="true"/> {busy?'Saving…':'Save bracket'}
      </button>
    </div>}
    {!signedIn&&(correctionsOpen||(!locked&&!standings))&&<a className="challenge-action ui-button-primary" href="/api/auth/steam">
      <LogIn size={15} aria-hidden="true"/> {correctionsOpen?'Sign in to revise your picks':'Sign in with Steam to enter'}
    </a>}
    <div className="bracket-challenge">
      <header className="challenge-toolbar">
        {locked&&viewing&&<h3 ref={entryPanel} tabIndex={-1}>{viewing.name}{score&&` · Rank ${score.rank} · ${score.points} ${score.points===1?'point':'points'}`}</h3>}
        {!hasBracket&&!entry&&<h3>Standings</h3>}
        {standings&&!entry?rules:<details className="challenge-rules">
          <summary>{correctionsOpen?'Picks reopened':locked?'Entries locked':'Entries open'} · Scoring &amp; deadlines</summary>
          {rules}
        </details>}
        {editable&&<p className="challenge-note" role="status">{notice||(correctionsOpen
          ?'LB11–LB14 and grand final only. Saved edits are public.'
          :'Pick a winner in each series. Saved picks stay private until entries lock.')}</p>}
      </header>
      {locked&&!correctionsOpen&&draft&&!standings&&<p role="status" className="challenge-note">Edits closed. Your last saved picks are shown.</p>}
      {(error||loadError)&&<p role="alert" className="playoff-error">{error||loadError}</p>}
      {standings&&!entry?<section className="challenge-standings" aria-label="Standings">
        {!locked?<p className="challenge-note">Standings and player brackets will be available when entries lock.</p>
        :data.standings?.length?<table className="challenge-table">
          <thead><tr><th scope="col">Rank</th><th scope="col">Player</th><th scope="col">Points</th></tr></thead>
          <tbody>{data.standings.map(row=><tr key={row.id}>
            <td>{row.rank}</td><td><button type="button" className="challenge-action" disabled={busy}
              onClick={()=>viewEntry(row)}>{row.name}{row.id===data.own?.id?' (you)':''}<ChevronRight size={14} aria-hidden="true"/></button></td><td>{row.points}</td>
          </tr>)}</tbody>
        </table>:<p className="challenge-note">No entries were submitted.</p>}
      </section>:<section aria-label="Bracket picks" className="challenge-bracket">
        <PlayoffBracketBoard compact highlightPaths bracket={bracket} predictions={predictions} roundDueDates={roundDueDates} teamSearch={teamSearch}
          summary={champion&&<span title={champion.name}>Champion pick · <strong>{champion.name}</strong></span>}
          renderPrediction={(match,label)=><PredictedSeries bracket={bracket} match={match} label={label}
            onPick={editable&&(!locked||editableIds?.includes(match.id))?pick:null} busy={busy} actual={data.results?.[match.id]}/>}/>
      </section>}
    </div>
  </>;
}
