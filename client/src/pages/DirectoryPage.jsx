import {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowDown, ArrowUp, ArrowUpRight, ChevronRight, Search} from 'lucide-react';
import LeagueFilter from '../components/LeagueFilter';
import TeamLogo from '../components/TeamLogo';
import {useLeagues} from '../context/LeagueContext';
import {PlayerChampionshipTrophies} from '../components/PlayerAwards';
import {seasonName} from '../utils/seasonName';
import SeasonCard from './SeasonCard';
import DirectoryDetails from './DirectoryDetails';
import './DirectoryPage.css';

const batchSize = 36;
const names = new Intl.Collator(undefined, {sensitivity:'base', numeric:true});
const accents = ['#60a5fa','#2dd4bf','#c084fc','#fbbf24','#fb7185','#38bdf8','#a3e635'];
const sortKeys = {name:'Name', GamesPlayed:'Games', WinPercentage:'Win %'};
const seasonSortKeys = {LeagueId:'Season', Teams:'Teams', Players:'Players', GamesPlayed:'Games'};

function RecentResults({games}) {
  return <div className="directory-form" aria-label="Recent results, oldest to newest">
    <span>Last {games.length}</span>
    {games.map(({id,won})=>{
      const label = `${won==null?'Result unknown':won?'Win':'Loss'} · Match ${id}`;
      return <Link key={id} to={`/match/${id}`} className={won==null?'unknown':won?'won':'lost'} title={label} aria-label={label}>
        {won==null?'?':won?'W':'L'}
      </Link>;
    })}
  </div>;
}

function DirectoryCard({entry,kind,action,onDetails}) {
  const {name,id,GamesPlayed,Wins,Unresolved=0,WinPercentage,Leagues,LeagueName,KDA} = entry;
  const team = kind==='team';
  const summary = team && (Leagues>1 ? `${Leagues} seasons · Latest ${seasonName(LeagueName)}` : seasonName(LeagueName));
  return <article className="directory-card" style={{'--accent':accents[id%accents.length]}}>
    <div className="directory-identity">
      {team&&<TeamLogo teamId={id} name={name} logoId={entry.LogoId}/>}
      <div className="directory-profile">
        <h2>
          <Link to={`/${kind}/${id}`} title={name}>{name}</Link>
          {!team&&<PlayerChampionshipTrophies awards={entry.championships||[]} size={15}/>}
        </h2>
        {team&&<span title={summary}>{summary}</span>}
      </div>
      <ArrowUpRight size={17} aria-hidden="true"/>
    </div>
    <dl className="directory-stats">
      <div><dt>Games</dt><dd>{GamesPlayed}</dd></div>
      <div><dt>Record</dt><dd><span className="won">{Wins}W</span> <span className="lost">{GamesPlayed-Wins-Unresolved}L</span>
        {Unresolved>0&&<span className="unknown" title="Unresolved results"> {Unresolved}?</span>}
      </dd></div>
      <div><dt>Win rate</dt><dd>{WinPercentage==null?'—':`${WinPercentage.toFixed(2)}%`}</dd></div>
      {!team&&<div><dt>KDA</dt><dd>{KDA?.toFixed(2)??'—'}</dd></div>}
    </dl>
    <div className="directory-footer">
      <RecentResults games={entry.recent}/>
      <button className="directory-action" type="button" aria-haspopup="dialog" aria-label={`${action} for ${name}`} onClick={onDetails}>
        {action} <ChevronRight size={15} aria-hidden="true"/>
      </button>
    </div>
  </article>;
}

export default function DirectoryPage({kind}) {
  const team = kind==='team';
  const season = kind==='league';
  const title = season?'Seasons':team?'Teams':'Players';
  const plural = title.toLowerCase();
  const {leagues} = useLeagues();
  const seasonOptions = leagues.map(row=>({...row,LeagueName:seasonName(row.LeagueName)}));
  const [league,setLeague] = useState('all');
  const [search,setSearch] = useState('');
  const [sort,setSort] = useState({key:season?'LeagueId':'GamesPlayed',ascending:false});
  const [limit,setLimit] = useState(batchSize);
  const [entries,setEntries] = useState(null);
  const [error,setError] = useState(false);
  const [retry,setRetry] = useState(0);
  const [selected,setSelected] = useState(null);
  const action = team?'Roster':'Teams';
  const leagueQuery = league==='all'?'':`leagueId=${encodeURIComponent(league)}`;

  useEffect(()=>{
    const controller = new AbortController();
    async function load() {
      setError(false);
      setEntries(null);
      try {
        const res = await fetch(`/api/${kind}s?cards=1${leagueQuery?'&'+leagueQuery:''}`,{signal:controller.signal});
        if (!res.ok) throw new Error();
        const data = await res.json();
        const rows = team?data.teams:data;
        if (!controller.signal.aborted) setEntries(rows.map(row=>({
          ...row,id:season?row.LeagueId:team?row.TeamId:row.PlayerId,
          name:String((season?row.LeagueName:team?row.TeamName:row.PlayerName)??'Unknown'),
        })));
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    load();
    return ()=>controller.abort();
  },[kind,team,season,leagueQuery,retry]);

  function changeSort(key) {
    setSort({key,ascending:key===sort.key?!sort.ascending:key==='name'});
    setLimit(batchSize);
  }

  const query = search.trim().toLowerCase();
  const rows = (entries||[]).filter(entry=>entry.name.toLowerCase().includes(query)
    || (season && entry.WinnerTeamName?.toLowerCase().includes(query))).sort((a,b)=>{
    const {key,ascending} = sort;
    if ((a[key]==null)!==(b[key]==null)) return a[key]==null?1:-1;
    const delta = key==='name'?names.compare(a.name,b.name):a[key]-b[key];
    return (ascending?delta:-delta)||b.GamesPlayed-a.GamesPlayed||names.compare(a.name,b.name)||a.id-b.id;
  });
  const Direction = sort.ascending?ArrowUp:ArrowDown;

  return <div className={`ui-page directory-page${season?' season-directory':''}`}>
    <header className="ui-tab-heading directory-heading">
      <h1>{title} {entries&&<span>{rows.length}</span>}</h1>
      <label className="directory-search"><Search size={16} aria-hidden="true"/>
        <input type="search" placeholder={season?'Season or team':`Search ${plural}`} aria-label={season?'Search seasons or champions':`Search ${plural}`} value={search}
          onChange={event=>{setSearch(event.target.value);setLimit(batchSize);}}/>
      </label>
      {!season&&<label className="directory-league"><span>Season</span>
        <LeagueFilter leagues={seasonOptions} value={league} onChange={value=>{setLeague(value);setLimit(batchSize);}}/>
      </label>}
      <div className="ui-tabs" role="group" aria-label={`Sort ${plural}`}>
        {Object.entries(season?seasonSortKeys:sortKeys).map(([key,label])=><button className="ui-tab" key={key} type="button"
          aria-pressed={sort.key===key} onClick={()=>changeSort(key)}>
          {label}{sort.key===key&&<Direction size={14} aria-label={sort.ascending?'Ascending':'Descending'}/>}
        </button>)}
      </div>
    </header>
    {error ? <p role="alert">Couldn’t load {plural}. <button onClick={()=>setRetry(retry+1)}>Retry</button></p>
      :!entries ? <p role="status">Loading {plural}…</p>
      :!rows.length ? <p role="status">No {plural} found{query?' for this search':''}.</p>
      :<div className="directory-grid">
        {rows.slice(0,limit).map(entry=>season
          ? <SeasonCard key={entry.id} season={entry} accent={accents[entry.id%accents.length]}/>
          : <DirectoryCard key={entry.id} entry={entry} kind={kind} action={action} onDetails={()=>setSelected(entry)}/>)}
      </div>}
    {rows.length>limit&&<div className="directory-more">
      <button type="button" onClick={()=>setLimit(limit+batchSize)}>Show more {plural}</button>
      <span>{limit} of {rows.length}</span>
    </div>}
    {selected&&<DirectoryDetails kind={kind} entry={selected} action={action} leagueQuery={leagueQuery} onClose={()=>setSelected(null)}/>}
  </div>;
}
