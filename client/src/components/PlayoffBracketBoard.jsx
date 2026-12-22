import {useLayoutEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {CalendarDays,ChevronLeft,ChevronRight} from 'lucide-react';
import {playoffMatches,playoffLabels,playoffResult,playoffSlotLabel,playoffFormat} from '../../../shared/playoffBracket.js';
import './CurrentPlayoffBracketView.css';

const kickoff=value=>value?new Date(value).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):null;
const dueDateFormat=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});

function RoundHeader({title,context,summary,dueDate,onDueDateChange}) {
  function openCalendar(event) {
    const input=event.currentTarget;
    if(typeof input.showPicker!=='function')return;
    try {input.showPicker();}catch {input.focus();}
  }
  return <header>
    <div className="playoff-round-title">
      <h4>{title}{dueDate&&<> <span aria-hidden="true">-</span> <time className="playoff-round-due" dateTime={dueDate}>
        Due by {dueDateFormat.format(new Date(dueDate))}
      </time></>}</h4>
      {onDueDateChange&&<div className="playoff-round-date">
        <CalendarDays size={15} aria-hidden="true"/>
        <input type="date" aria-label={`Due date for ${context}`} title={`Due date for ${context}`}
          min="0001-01-01" max="9999-12-31" value={dueDate??''}
          onClick={openCalendar} onKeyDown={event=>{if(event.key==='Enter')openCalendar(event);}}
          onChange={event=>onDueDateChange(event.target.value)}/>
      </div>}
    </div>
    <span>{summary}</span>
  </header>;
}

function OfficialSeries({game,result,bracket,label,onSelect}) {
  const status=game.seriesStatus==='needs_review'||!result.valid?'Needs review':game.live?'Live':result.complete?'Complete'
    :game.seriesStatus==='closed'?'Closed · incomplete':game.seriesStatus==='needs_format'?'Set format':result.a||result.b?'In progress':!game.team1Id||!game.team2Id?'Awaiting teams':game.kickoff?'Scheduled':'Ready';
  const time=kickoff(game.kickoff);
  return <>
    <div className="playoff-match-heading">
      {onSelect?<button type="button" className="playoff-match-edit" onClick={()=>onSelect(game.id)} aria-label={`Edit ${label}`}>{label}<span>Edit</span></button>:<strong>{label}</strong>}
      {status!=='Complete'&&<span className={`playoff-status status-${status.toLowerCase().replaceAll(' ','-')}`}>{status}</span>}
    </div>
    {[1,2].map(slot=>{
      const id=game[`team${slot}Id`],name=String(game[`team${slot}Name`]||'TBD'),seed=game[`team${slot}Seed`];
      const source=playoffSlotLabel(bracket,game.id,slot);
      return <div key={slot} className={`playoff-team${result.winnerSlot===slot?' is-winner':''}${result.loserSlot===slot?' is-loser':''}`}>
        <div className="playoff-team-copy"><div className="playoff-team-name">{seed&&<span className="playoff-seed">{seed}</span>}
          {id?<Link to={`/team/${id}`} title={name}>{name}</Link>:<span className="playoff-placeholder">{source==='Select team'?'Unassigned':source}</span>}</div>
          {source!=='Select team'&&id&&<small>{source}</small>}</div>
        <strong className="playoff-score" aria-label={`${id?name:source} score`}>{id?game[`team${slot}Score`]||0:'–'}</strong>
      </div>;
    })}
    <div className="playoff-match-meta">{time?<span>{time} NY</span>:<span>{game.bracket==='grand'?'Championship series':game.resultSource==='manual'?'Manual score':'Time to be announced'}</span>}
      {game.seriesId&&<Link to={`/series/${game.seriesId}`}>View series</Link>}</div>
  </>;
}

function MatchCard({match,bracket,detail={},labels,onSelect,selected,related,dimmed,onFocus,children}) {
  const game={...match,...detail,bestOf:detail.bestOf||playoffFormat(match)},result=playoffResult(game);
  const label=labels.get(match.id);
  const click=event=>{if(onSelect&&!event.target.closest('a,button'))onSelect(match.id);};
  return <article className={`playoff-match${selected?' is-selected':''}${related?' is-related':''}${dimmed?' is-dimmed':''}${result.complete?' is-complete':''}${game.live?' is-live':''}`}
    data-match-id={match.id} onClick={click} onMouseEnter={()=>onFocus(match.id)} onMouseLeave={()=>onFocus(null)} onFocus={()=>onFocus(match.id)} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))onFocus(null);}}>
    {children??<OfficialSeries game={game} result={result} bracket={bracket} label={label} onSelect={onSelect}/>}
    <div className="playoff-match-path">{game.winnerTo?<span>Win → {labels.get(game.winnerTo)||game.winnerTo}</span>:<span>Win → Champion</span>}
      <span>{game.loserTo?`Loss → ${labels.get(game.loserTo)||game.loserTo}`:game.bracket==='grand'?'Loss → Runner-up':'Loss → Eliminated'}</span></div>
  </article>;
}

function RoundStrip({kind,roundCount,swipeable,searchField,progress,children}) {
  const scrollRef=useRef(null);
  const [roundIndex,setRoundIndex]=useState(0);
  const name=kind==='upper'?'Upper':'Lower';

  useLayoutEffect(()=>{
    if(!swipeable)return;
    const strip=scrollRef.current;
    const rounds=Array.from(strip.firstElementChild.children);
    const mobile=window.matchMedia('(max-width: 767px)');

    function syncRound() {
      if(!mobile.matches) {
        rounds.forEach(round=>{round.inert=false;});
        return;
      }
      if(!strip.clientWidth||!rounds.length)return;

      const index=Math.min(rounds.length-1,Math.round(strip.scrollLeft/strip.clientWidth));
      setRoundIndex(index);
      strip.style.setProperty('--visible-round-height',`${rounds[index].offsetHeight}px`);
      rounds.forEach((round,position)=>{
        if(position!==index&&round.contains(document.activeElement))strip.focus({preventScroll:true});
        round.inert=position!==index;
      });
    }

    const observer=new ResizeObserver(syncRound);
    rounds.forEach(round=>observer.observe(round));
    strip.addEventListener('scroll',syncRound,{passive:true});
    mobile.addEventListener('change',syncRound);
    syncRound();
    return ()=>{
      observer.disconnect();
      strip.removeEventListener('scroll',syncRound);
      mobile.removeEventListener('change',syncRound);
      rounds.forEach(round=>{round.inert=false;});
    };
  },[roundCount,swipeable]);

  function moveRound(index) {
    const strip=scrollRef.current;
    const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    strip.scrollTo({left:index*strip.clientWidth,behavior:reducedMotion?'auto':'smooth'});
  }

  return <section className="playoff-branch">
    <div className="playoff-branch-heading">
      <h3><span className={`playoff-branch-dot ${kind}`}/>{name} bracket</h3>
      {searchField}
      {swipeable&&roundCount>1&&<div className="playoff-round-nav" role="group" aria-label={`${name} bracket round navigation`}>
        <button type="button" aria-label={`Previous ${kind} bracket round`} disabled={roundIndex===0} onClick={()=>moveRound(roundIndex-1)}>
          <ChevronLeft size={18} aria-hidden="true"/>
        </button>
        <span aria-live="polite" aria-atomic="true">{roundIndex+1} / {roundCount}</span>
        <button type="button" aria-label={`Next ${kind} bracket round`} disabled={roundIndex>=roundCount-1} onClick={()=>moveRound(roundIndex+1)}>
          <ChevronRight size={18} aria-hidden="true"/>
        </button>
      </div>}
      {progress&&<div className="playoff-branch-progress">{progress}</div>}
    </div>
    <div className={`playoff-rounds-scroll playoff-${kind}`} role="region" ref={scrollRef} tabIndex={0} aria-label={`${name} bracket rounds`}>
      <div className="playoff-rounds">{children}</div>
    </div>
  </section>;
}

export function PlayoffTeamSearch({value,onChange}) {
  return <label className="playoff-search"><span className="sr-only">Find a team in the bracket</span>
    <input type="search" placeholder="Find a team" value={value} onChange={event=>onChange(event.target.value)}/>
  </label>;
}

export default function PlayoffBracketBoard({bracket,matchDetails={},onSelect,selectedId,predictions,renderPrediction,summary,teamSearch,
  roundDueDates=bracket.roundDueDates,onDueDateChange,swipeable=true}) {
  const [search,setSearch]=useState(''),[hovered,setHovered]=useState(null);
  const matches=playoffMatches(bracket),labels=playoffLabels(bracket),focus=selectedId||hovered;
  const focused=matches.find(match=>match.id===focus);
  const related=new Set(focus?[focus,focused?.winnerTo,focused?.loserTo,...matches.filter(match=>match.winnerTo===focus||match.loserTo===focus).map(match=>match.id)]:[]);
  const needle=(teamSearch??search).trim().toLocaleLowerCase();
  const searchField=teamSearch==null&&<PlayoffTeamSearch value={search} onChange={setSearch}/>;
  function card(match) {
    const prediction=predictions?.[match.id];
    const names=prediction?prediction.teams.map(team=>team?.name):[match.team1Name,match.team2Name];
    const dimmed=Boolean(needle)&&!names.some(name=>String(name||'').toLocaleLowerCase().includes(needle));
    return <MatchCard key={match.id} match={match} bracket={bracket} detail={matchDetails[match.id]} labels={labels} onSelect={onSelect}
      selected={selectedId===match.id} related={related.has(match.id)} dimmed={dimmed} onFocus={setHovered}>
      {prediction&&renderPrediction(prediction,labels.get(match.id))}
    </MatchCard>;
  }
  function header(key,title,context,summary) {
    return <RoundHeader title={title} context={context} summary={summary} dueDate={roundDueDates?.[key]}
      onDueDateChange={onDueDateChange?date=>onDueDateChange(key,date):undefined}/>;
  }
  function progress(items,kind) {
    if(predictions)return kind==='upper'?summary:null;
    const series=items.flatMap(round=>round.matches);
    if(kind==='upper')series.push(...bracket.grandFinals);
    const complete=series.filter(match=>playoffResult({...match,...matchDetails[match.id]}).complete).length;
    return <span title={kind==='upper'?'Includes the grand final':undefined}>
      <span className="playoff-series-count">{complete} / {series.length}</span> <span className="playoff-series-label">series </span>complete
    </span>;
  }
  function rounds(items,kind) {
    const max=Math.max(1,...items.map(round=>round.matches.length));
    const name=kind==='upper'?'Upper':'Lower';
    return <RoundStrip kind={kind} roundCount={items.length+(kind==='upper'?1:0)} swipeable={swipeable}
      searchField={kind==='upper'?searchField:null} progress={progress(items,kind)}>
        {items.map((round,index)=><section className="playoff-round" key={round.round}>
          {header(`${kind}:${round.round}`,index===items.length-1?`${name} final`:`Round ${round.round}`,
            `${name.toLowerCase()} bracket round ${round.round}`,`${round.matches.length} series`)}
          <div className="playoff-round-matches" style={{gridTemplateRows:`repeat(${max}, minmax(208px, 1fr))`}}>
            {round.matches.map((match,i)=><div className="playoff-match-slot" key={match.id} style={{gridRow:`${Math.floor(i*max/round.matches.length)+1} / ${Math.floor((i+1)*max/round.matches.length)+1}`}}>{card(match)}</div>)}
          </div>
        </section>)}
        {kind==='upper'&&<section className="playoff-round playoff-final">
          {header('grand:1','Grand final','the grand final','Championship')}
          <div className="playoff-final-match">{bracket.grandFinals.map(card)}</div>
        </section>}
    </RoundStrip>;
  }
  return <div className={`playoff-board${swipeable?' is-swipeable':''}`}>
    {rounds(bracket.upperBracket,'upper')}
    {rounds(bracket.lowerBracket,'lower')}
  </div>;
}
