import {useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {X} from 'lucide-react';
import HeroDisplay from '../components/HeroDisplay';
import TeamStandIns from '../components/TeamStandIns';
import {teamRosterGroups} from '../utils/rosterDisplayMembers';

const average = (value,places=2)=>value?.toFixed(places)??'—';

function Averages({row}) {
  return <div className="directory-averages">
    <span>K/D/A <b>{[row.AvgKills,row.AvgDeaths,row.AvgAssists].map(value=>average(value,1)).join(' / ')}</b></span>
    <span>Last hits <b>{average(row.AvgLastHits)}</b></span>
    <span>GPM <b>{average(row.AvgGPM)}</b></span>
    <span>XPM <b>{average(row.AvgXPM)}</b></span>
  </div>;
}

function HeroStats({heroes}) {
  return heroes.map(hero=><div key={hero.HeroId} className="directory-breakdown">
    <div className="directory-detail-heading">
      <HeroDisplay heroId={hero.HeroId} heroName={hero.HeroName} iconSize={26}/>
      <span>{hero.GamesPlayed} played · {average(hero.WinPercentage)}% wins</span>
    </div>
    <Averages row={hero}/>
  </div>);
}

function PlayerRows({players}) {
  return players.map(player=>player.pending
    ? <div key={`pending:${player.Slot}`} className="directory-breakdown">Player TBD</div>
    : <div key={player.PlayerId} className="directory-breakdown">
    <div className="directory-detail-heading">
      <Link to={`/player/${player.PlayerId}`}>{player.PlayerName}</Link>
      <span>{player.GamesPlayed} played{player.StandInGames>0&&` · ${player.StandInGames} as stand-in`}</span>
    </div>
    {player.GamesPlayed>0&&<Averages row={player}/>}
    {!!player.heroes?.length&&<details>
      <summary>Top heroes</summary>
      <HeroStats heroes={player.heroes}/>
    </details>}
  </div>);
}

function Roster({roster,players}) {
  const {members,standIns} = teamRosterGroups(roster,players);
  if (!members.length) return <p>No details available.</p>;
  return <>
    {roster?.Source === 'generated' && <small>Estimated roster</small>}
    <PlayerRows players={members}/>
    <TeamStandIns count={standIns.length} roster={roster}>
      <PlayerRows players={standIns}/>
    </TeamStandIns>
  </>;
}

export default function DirectoryDetails({entry,kind,action,leagueQuery,onClose}) {
  const dialog = useRef(null);
  const [data,setData] = useState(null);
  const [error,setError] = useState(false);
  const [retry,setRetry] = useState(0);
  const team = kind==='team';
  const path = team?`teams/${entry.id}/players`:`players/${entry.id}/details`;
  const query = new URLSearchParams(leagueQuery);
  query.set('view',team?'roster':'teams');
  const url = `/api/${path}${query.size?'?'+query:''}`;
  useEffect(()=>{
    const element = dialog.current;
    element.showModal();
    return ()=>element.close();
  },[]);
  useEffect(()=>{
    const controller = new AbortController();
    setError(false);
    fetch(url,{signal:controller.signal}).then(res=>{
      if (!res.ok) throw new Error();
      return res.json();
    }).then(rows=>{
      if (!controller.signal.aborted) setData(rows);
    }).catch(()=>{if (!controller.signal.aborted) setError(true);});
    return ()=>controller.abort();
  },[url,retry]);

  return <dialog className="directory-dialog" ref={dialog} aria-labelledby="directory-title"
    onCancel={onClose} onClick={event=>{if (event.target===event.currentTarget) onClose();}}>
    <header>
      <h2 id="directory-title"><Link to={`/${kind}/${entry.id}`}>{entry.name}</Link> · {action}</h2>
      <button type="button" onClick={onClose} aria-label="Close"><X size={18}/></button>
    </header>
    <div className="directory-detail-body">
      {error?<p role="alert">Couldn’t load details. <button onClick={()=>setRetry(retry+1)}>Retry</button></p>
        :!data?<p role="status">Loading…</p>
        :team?<Roster roster={data.roster} players={data.players}/>
        :!data.length?<p>No details available.</p>
        :data.map(row=><div className="directory-breakdown directory-detail-heading" key={row.TeamId}>
          <Link to={`/team/${row.TeamId}`}>{row.TeamName}</Link>
          <span>{row.GamesPlayed} played · {average(row.WinPercentage)}% wins</span>
        </div>)}
    </div>
  </dialog>;
}
