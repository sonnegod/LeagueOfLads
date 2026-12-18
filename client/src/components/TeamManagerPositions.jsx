import {useEffect,useState} from 'react';
import {ChevronDown,ChevronUp,Crown} from 'lucide-react';
import {Link} from 'react-router-dom';

export default function TeamManagerPositions({season,team,managerId,onSaved}) {
  const savedOrder=JSON.stringify(team.order);
  const [order,setOrder]=useState(team.order);
  const [busy,setBusy]=useState(null),[error,setError]=useState(''),[message,setMessage]=useState('');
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
    setBusy('positions');setError('');setMessage('');
    try {
      const response=await fetch('/api/team-manager/positions',{
        method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({seasonId:season.id,teamKey:team.key,
          order,expectedOrder:team.order,expectedRoster:team.slots}),
      });
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Unable to save positions.');
      setMessage('Roster positions saved.');onSaved(result);
    }catch(err){setError(err.message);}finally{setBusy(null);}
  }

  async function changeCoCaptain(playerId,name,enabled) {
    if(busy)return;
    setBusy('captain');setError('');setMessage('');
    try {
      const response=await fetch('/api/team-manager/co-captains',{
        method:'PUT',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({seasonId:season.id,teamKey:team.key,playerId,enabled}),
      });
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Unable to change co-captain access.');
      setMessage(enabled?`${name} is now a co-captain.`:`Removed ${name}’s co-captain access.`);
      onSaved(result);
    }catch(err){setError(err.message);}finally{setBusy(null);}
  }

  return <section className="ui-panel roster-request-panel" aria-labelledby="team-manager-roster-heading">
    <h2 id="team-manager-roster-heading">Roster positions</h2>
    <form onSubmit={save}>
      <ol className="roster-request-list">
        {order.map((slot,index)=>{
          const player=team.slots.find(item=>item.slot===slot);
          const name=player?.pending?'Player TBD':player?.name||(player?.playerId?`Player ${player.playerId}`:'Open slot');
          const playerId=player?.pending?null:player?.playerId;
          const isCaptain=Boolean(playerId&&playerId===team.captainId);
          const isCoCaptain=Boolean(playerId&&team.coCaptainIds?.includes(playerId));
          const action=isCoCaptain?`Remove co-captain access for ${name}`:`Make ${name} a co-captain`;
          return <li className="team-manager-position" key={slot}>
            <span>Pos {index+1}</span>
            {playerId?<div><Link to={`/player/${playerId}`}>{name}</Link>
              {(isCaptain||isCoCaptain)&&<small className="team-manager-captain-label">{isCaptain?'Captain':'Co-captain'}</small>}</div>:<span>{name}</span>}
            <div className="roster-request-actions">
              {playerId&&!isCaptain&&playerId!==managerId&&<button type="button" className={`team-manager-captain-action${isCoCaptain?' is-co-captain':''}`}
                disabled={Boolean(busy)} title={action} aria-label={action} onClick={()=>changeCoCaptain(playerId,name,!isCoCaptain)}>
                <Crown size={16} aria-hidden="true"/>
              </button>}
              <button type="button" disabled={Boolean(busy)||index===0} aria-label={`Move ${name} up`} onClick={()=>move(index,-1)}><ChevronUp size={16} aria-hidden="true"/></button>
              <button type="button" disabled={Boolean(busy)||index===order.length-1} aria-label={`Move ${name} down`} onClick={()=>move(index,1)}><ChevronDown size={16} aria-hidden="true"/></button>
            </div>
          </li>;
        })}
      </ol>
      <button className="ui-button-primary" disabled={Boolean(busy)||!changed}>{busy==='positions'?'Saving…':'Save positions'}</button>
    </form>
    {error&&<p role="alert" className="roster-request-error">{error}</p>}
    {message&&<p role="status">{message}</p>}
  </section>;
}
