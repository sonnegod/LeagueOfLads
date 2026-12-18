import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import './RosterReplacementRequests.css';

const endpoint='/api/admin/rosters/replacement-requests';
const mmrFormat=new Intl.NumberFormat('en-US');
const submittedDate=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium',timeStyle:'short'});

export default function AdminRosterRequests({refreshKey,onApproved}) {
  const [requests,setRequests]=useState(null),[busy,setBusy]=useState(null);
  const [error,setError]=useState(''),[message,setMessage]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    fetch(endpoint,{signal:controller.signal}).then(async response=>{
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Unable to load replacement requests.');
      if(!controller.signal.aborted)setRequests(result.requests);
    }).catch(err=>{if(!controller.signal.aborted)setError(err.message);});
    return()=>controller.abort();
  },[refreshKey]);

  async function decide(request,decision) {
    if(busy!==null)return;
    setBusy(request.RequestId);setError('');setMessage('');
    try {
      const response=await fetch(`${endpoint}/${request.RequestId}/decision`,{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision}),
      });
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Unable to review the request.');
      setRequests(current=>current?.filter(row=>row.RequestId!==request.RequestId));
      setMessage(decision==='approved'?`Request #${request.RequestId} approved. The roster was updated.`:`Request #${request.RequestId} denied.`);
      if(decision==='approved')onApproved();
    }catch(err){setError(err.message);}finally{setBusy(null);}
  }

  return <section className="ui-panel roster-request-panel" aria-labelledby="admin-roster-requests">
    <h2 id="admin-roster-requests">Replacement requests{requests?.length>0&&` (${requests.length})`}</h2>
    {error&&<p role="alert" className="roster-request-error">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {!requests&&!error&&<p role="status">Loading replacement requests…</p>}
    {requests?.length===0&&<p>No pending requests.</p>}
    {requests?.length>0&&<ul className="roster-request-list">{requests.map(request=><li key={request.RequestId} className="roster-request-row">
      <div>
        <strong>{request.TeamName}</strong>
        <small>#{request.RequestId} · {request.LeagueName} · {request.CaptainName||`Captain ${request.CaptainId}`} · <time dateTime={request.CreatedAtUtc}>{submittedDate.format(new Date(request.CreatedAtUtc))} NY</time></small>
        <div className="roster-request-players">
          <div><span>Outgoing </span><Link to={`/player/${request.OutgoingId}`}>{request.OutgoingName}</Link><span> ({request.OutgoingId})</span>
            {request.OutgoingMMR!=null&&<span> · {mmrFormat.format(request.OutgoingMMR)} recorded MMR</span>}</div>
          <div><span>Replacement </span>{request.IncomingName}<span> ({request.IncomingId})</span>
            {request.IncomingMMR!=null&&<span> · {mmrFormat.format(request.IncomingMMR)} reported MMR</span>}</div>
        </div>
        {request.Note&&<p>{request.Note}</p>}
      </div>
      <div className="roster-request-actions">
        <button type="button" className="ui-button-primary" disabled={busy!==null}
          aria-label={`Approve request ${request.RequestId}`} onClick={()=>decide(request,'approved')}>Approve</button>
        <button type="button" className="ui-button-danger" disabled={busy!==null}
          aria-label={`Deny request ${request.RequestId}`} onClick={()=>decide(request,'denied')}>Deny</button>
      </div>
    </li>)}</ul>}
  </section>;
}
