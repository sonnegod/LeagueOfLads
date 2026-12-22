import {useEffect,useState} from 'react';

const date=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium',timeStyle:'short'});
const stageLabel={regular:'Groups',tiebreaker:'Tiebreakers',playoff:'Playoffs'};

export default function TeamManagerSchedule({season,team}) {
  const [data,setData]=useState(null),[loading,setLoading]=useState(true),[refresh,setRefresh]=useState(0);
  const [opponent,setOpponent]=useState(''),[format,setFormat]=useState(''),[localTime,setLocalTime]=useState('');
  const [reschedule,setReschedule]=useState(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const url='/api/team-manager/schedule';
  useEffect(()=>{
    const controller=new AbortController();
    fetch(`${url}?seasonId=${season.id}&teamKey=${team.key}`,{signal:controller.signal}).then(async response=>{
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Unable to load your schedule.');
      if(!controller.signal.aborted)setData(result);
    }).catch(err=>{if(!controller.signal.aborted)setError(err.message);})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[season.id,team.key,refresh]);

  const opponents=data?.opponents.filter(item=>!data.requests.some(row=>row.Status==='pending'&&row.Stage===data.stage&&row.OpponentKey===item.key)
    &&!data.upcoming.some(event=>event.Stage===data.stage&&event.OpponentKey===item.key))||[];
  const selectedOpponent=opponents.find(item=>String(item.key)===opponent);
  const formats=selectedOpponent?.formats??data?.formats;
  const bestOf=reschedule?.BestOf||(formats?.includes(Number(format))?Number(format):selectedOpponent?.bestOf??formats?.[0]);

  async function submit(event) {
    event.preventDefault();
    if(busy||loading||!data||(!selectedOpponent&&!reschedule)||!localTime)return;
    setBusy(true);setError('');setMessage('');
    try {
      const response=await fetch(url,{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({seasonId:season.id,teamKey:team.key,
          opponentKey:reschedule?.OpponentKey??selectedOpponent?.key,localTime,bestOf,stage:data.stage,
          eventId:reschedule?.EventId,revision:reschedule?.Revision}),
      });
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Unable to submit scheduling request.');
      setData(result);setReschedule(null);setOpponent('');setFormat('');setLocalTime('');
      setMessage(`Schedule request #${result.requestId} submitted for review.`);
    }catch(err){setError(err.message);}finally{setBusy(false);}
  }

  return <>
    <section className="ui-panel roster-request-panel">
      <div className="team-manager-section-heading"><h2>Upcoming series</h2>
        <button type="button" disabled={busy||loading} onClick={()=>{setLoading(true);setError('');setReschedule(null);setRefresh(value=>value+1);}}>Refresh</button></div>
      {loading&&<p role="status">Loading schedule…</p>}
      {error&&<p role="alert" className="roster-request-error">{error}</p>}
      {data&&!data.upcoming.length&&<p>No confirmed upcoming series.</p>}
      {!!data?.upcoming.length&&<ul className="roster-request-list">{data.upcoming.map(event=>{
        const pending=data.requests.some(row=>row.Status==='pending'&&row.Stage===event.Stage&&row.OpponentKey===event.OpponentKey);
        return <li className="roster-request-row" key={event.EventId}>
          <div><strong>{team.name} vs {event.OpponentName}</strong><small>{date.format(new Date(event.ScheduledStartUtc))} NY · {stageLabel[event.Stage]} · BO{event.BestOf}</small></div>
          <button type="button" disabled={busy||loading||pending} onClick={()=>{setReschedule(event);setLocalTime('');setMessage('');setError('');}}>Request new time</button>
        </li>;
      })}</ul>}
    </section>
    {data&&<>
      <section className="ui-panel roster-request-panel">
        <h2>{reschedule?'Request a new time':'Request a kickoff'}</h2>
        <form className="roster-request-form" onSubmit={submit}>
          <label>Your team<input readOnly value={team.name}/></label>
          <label>Opponent{reschedule?<input readOnly value={reschedule.OpponentName}/>:<select value={selectedOpponent?opponent:''} disabled={busy||loading} required onChange={event=>{setOpponent(event.target.value);setFormat('');}}>
            <option value="">{opponents.length?'Select another team':'No opponents available'}</option>
            {opponents.map(item=><option key={item.key} value={item.key}>{item.name}</option>)}
          </select>}</label>
          <label>{reschedule?'New kickoff (New York time)':'Kickoff (New York time)'}<input type="datetime-local" value={localTime}
            disabled={busy||loading} required onChange={event=>setLocalTime(event.target.value)}/></label>
          <label>Series format{reschedule||formats.length===1?<input readOnly value={`${stageLabel[reschedule?.Stage||data.stage]} · BO${bestOf}`}/>:
            <select value={bestOf} disabled={busy||loading} onChange={event=>setFormat(event.target.value)}>
              {formats.map(value=><option key={value} value={value}>{stageLabel[data.stage]} · BO{value}</option>)}
            </select>}</label>
          <div className="roster-request-actions"><button className="ui-button-primary" disabled={busy||loading||(!reschedule&&!selectedOpponent)||!localTime}>
            {busy?'Submitting…':'Submit for review'}</button>
            {reschedule&&<button type="button" disabled={busy} onClick={()=>{setReschedule(null);setLocalTime('');}}>Cancel</button>}
          </div>
        </form>
        {message&&<p role="status">{message}</p>}
      </section>
      <section className="ui-panel roster-request-panel">
        <h2>Schedule requests</h2>
        {data.requests.length?<ul className="roster-request-list">{data.requests.map(row=><li className="roster-request-row" key={row.RequestId}>
          <div><strong>{team.name} vs {row.OpponentName||`Team ${row.OpponentKey}`}</strong>
            <small>{row.PreviousKickoffUtc?'New time · ':''}{date.format(new Date(row.KickoffUtc))} NY · {stageLabel[row.Stage]} · BO{row.BestOf}</small></div>
          <span className={`roster-request-status is-${row.Status}`}>{row.Status}</span>
        </li>)}</ul>:<p>No schedule requests yet.</p>}
      </section>
    </>}
  </>;
}
