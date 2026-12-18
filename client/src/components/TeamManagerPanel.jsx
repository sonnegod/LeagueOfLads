import {useState} from 'react';
import RosterPlayerPicker from './RosterPlayerPicker';
import TeamManagerPositions from './TeamManagerPositions';
import TeamManagerSchedule from './TeamManagerSchedule';
import './RosterReplacementRequests.css';

const submittedDate=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium',timeStyle:'short'});
const blank={outgoingId:'',incomingId:'',incomingName:'',incomingMmr:'',note:''};

function ReplacementForm({season,team,onSubmitted}) {
  const [form,setForm]=useState(blank),[pickerKey,resetPicker]=useState(0);
  const [saving,setSaving]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const pendingSlots=new Set(team.requests.filter(request=>request.Status==='pending').map(request=>request.Slot));
  const available=team.players.filter(player=>!pendingSlots.has(player.slot));
  const outgoing=available.find(player=>String(player.id)===form.outgoingId);
  const change=(key,value)=>setForm(current=>({...current,[key]:value}));

  async function submit(event) {
    event.preventDefault();
    if(!outgoing||!form.incomingId||saving)return;
    if(form.outgoingId===form.incomingId){setError('Choose a different replacement player.');return;}
    setSaving(true);setError('');setMessage('');
    try {
      const response=await fetch('/api/team-manager/replacement-requests',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...form,seasonId:season.id,teamKey:team.key}),
      });
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Unable to submit the request.');
      setForm(blank);resetPicker(key=>key+1);setMessage(`Request #${result.requestId} submitted for review.`);
      onSubmitted(result);
    }catch(err){setError(err.message);}finally{setSaving(false);}
  }

  return <section className="ui-panel roster-request-panel" aria-labelledby="replacement-request-title">
    <h2 id="replacement-request-title">Request a player replacement</h2>
    <form className="roster-request-form" onSubmit={submit}>
      <label>Outgoing player<select required value={outgoing?form.outgoingId:''} disabled={saving||!available.length}
        onChange={event=>change('outgoingId',event.target.value)}>
        <option value="">{available.length?'Select from your roster':'No positions available for a new request'}</option>
        {available.map(player=><option key={player.id} value={player.id}>Pos {player.position} · {player.name}</option>)}
      </select></label>
      <RosterPlayerPicker key={pickerKey} id={`request-replacement-${team.key}`} label="Replacement player" required options={[]}
        accountId={form.incomingId} searchUrl="/api/team-manager/players" disabled={saving||!available.length}
        onChange={(id,name)=>setForm(current=>({...current,incomingId:id,incomingName:name,incomingMmr:''}))}/>
      <label>Replacement MMR (optional)<input type="number" min="1" step="1" value={form.incomingMmr} disabled={saving||!form.incomingId}
        onChange={event=>change('incomingMmr',event.target.value)}/></label>
      <label>Note for admins (optional)<input maxLength={300} value={form.note} disabled={saving||!available.length}
        onChange={event=>change('note',event.target.value)}/></label>
      <div className="roster-request-actions">
        <button className="ui-button-primary" disabled={!outgoing||!form.incomingId||saving}>{saving?'Submitting…':'Submit request'}</button>
      </div>
    </form>
    {error&&<p role="alert" className="roster-request-error">{error}</p>}
    {message&&<p role="status">{message}</p>}
  </section>;
}

export default function TeamManagerPanel({data,onSubmitted}) {
  const [selectedTeam,setSelectedTeam]=useState(null);
  const [section,setSection]=useState('roster');
  const team=data.teams.find(item=>item.key===selectedTeam)||data.teams[0];
  return <div className="team-manager-panels">
    <header className="team-manager-heading">
      <h2>{team.name}</h2><span>{data.season.name}</span>
      {data.teams.length>1&&<select aria-label="Team" value={team.key} onChange={event=>setSelectedTeam(Number(event.target.value))}>
        {data.teams.map(item=><option key={item.key} value={item.key}>{item.name}</option>)}
      </select>}
    </header>
    <div className="ui-tabs team-manager-tabs" aria-label="Team Manager sections">
      {[['roster','Roster'],['schedule','Schedule']].map(([key,label])=><button className="ui-tab" type="button" key={key}
        aria-pressed={section===key} onClick={()=>setSection(key)}>{label}</button>)}
    </div>
    {section==='schedule'?<TeamManagerSchedule key={team.key} season={data.season} team={team}/>:<>
    <TeamManagerPositions key={`positions:${team.key}`} season={data.season} team={team} managerId={data.managerId} onSaved={onSubmitted}/>
    <ReplacementForm key={team.key} season={data.season} team={team} onSubmitted={onSubmitted}/>
    <section className="ui-panel roster-request-panel" aria-labelledby="team-request-history">
      <h2 id="team-request-history">Replacement requests</h2>
      {!team.requests.length?<p>No replacement requests yet.</p>:<ul className="roster-request-list">
        {team.requests.map(request=><li key={request.RequestId} className="roster-request-row">
          <div><strong>{request.OutgoingName} → {request.IncomingName}</strong>
            <small>#{request.RequestId} · <time dateTime={request.CreatedAtUtc}>{submittedDate.format(new Date(request.CreatedAtUtc))} NY</time></small>
            {request.Note&&<p>{request.Note}</p>}
          </div>
          <span className={`roster-request-status is-${request.Status}`}>{request.Status}</span>
        </li>)}
      </ul>}
    </section>
    </>}
  </div>;
}
