import {useEffect,useState} from 'react';
import {ChevronDown,ChevronUp} from 'lucide-react';
import {Link} from 'react-router-dom';

export default function TeamManagerPositions({season,team,onSaved}) {
  const savedOrder=JSON.stringify(team.order);
  const [order,setOrder]=useState(team.order);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  useEffect(()=>{setOrder(JSON.parse(savedOrder));},[savedOrder]);
  const changed=JSON.stringify(order)!==savedOrder;

  function move(index,step) {
    setOrder(current=>{
      const next=[...current];
      [next[index],next[index+step]]=[next[index+step],next[index]];
      return next;
    });
    setError('');setMessage('');
  }

  async function save(event) {
    event.preventDefault();
    if(busy||!changed)return;
    setBusy(true);setError('');setMessage('');
    try {
      const response=await fetch('/api/team-manager/positions',{
        method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({seasonId:season.id,teamKey:team.key,
          order,expectedOrder:team.order,expectedRoster:team.slots}),
      });
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Unable to save positions.');
      setMessage('Roster positions saved.');onSaved(result);
    }catch(err){setError(err.message);}finally{setBusy(false);}
  }

  return <section className="ui-panel roster-request-panel" aria-labelledby="team-manager-roster-heading">
    <h2 id="team-manager-roster-heading">Roster positions</h2>
    <form onSubmit={save}>
      <ol className="roster-request-list">
        {order.map((slot,index)=>{
          const player=team.slots.find(item=>item.slot===slot);
          const name=player?.pending?'Player TBD':player?.name||(player?.playerId?`Player ${player.playerId}`:'Open slot');
          return <li className="team-manager-position" key={slot}>
            <span>Pos {index+1}</span>
            {player?.playerId&&!player.pending?<Link to={`/player/${player.playerId}`}>{name}</Link>:<span>{name}</span>}
            <div className="roster-request-actions">
              <button type="button" disabled={busy||index===0} aria-label={`Move ${name} up`} onClick={()=>move(index,-1)}><ChevronUp size={16} aria-hidden="true"/></button>
              <button type="button" disabled={busy||index===order.length-1} aria-label={`Move ${name} down`} onClick={()=>move(index,1)}><ChevronDown size={16} aria-hidden="true"/></button>
            </div>
          </li>;
        })}
      </ol>
      <button className="ui-button-primary" disabled={busy||!changed}>{busy?'Saving…':'Save positions'}</button>
    </form>
    {error&&<p role="alert" className="roster-request-error">{error}</p>}
    {message&&<p role="status">{message}</p>}
  </section>;
}
