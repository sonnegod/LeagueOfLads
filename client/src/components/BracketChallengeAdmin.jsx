import {useState} from 'react';
import './BracketChallenge.css';

export default function BracketChallengeAdmin({data,started,disabled,onChange}) {
  const [deadline,setDeadline]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const challenge=data.challenge;
  async function submit(event) {
    event.preventDefault();
    setBusy(true);setError('');
    try {
      const response=await fetch('/api/admin/playoffChallenge',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({leagueId:data.leagueId,revision:data.revision,localDeadline:deadline}),
      });
      const value=await response.json();
      if(!response.ok)throw Error(value.error||'Unable to save the challenge.');
      setDeadline('');
      onChange(value.challenge);
    } catch(cause) {setError(cause.message);}
    finally {setBusy(false);}
  }
  const closingTime=challenge&&new Intl.DateTimeFormat('en-US',{
    timeZone:'America/New_York',month:'short',day:'numeric',year:'numeric',
    hour:'numeric',minute:'2-digit',timeZoneName:'short',
  }).format(new Date(challenge.lockedAt||challenge.closesAt));
  return <section className="challenge-admin">
    <h3>Bracket Challenge</h3>
    {challenge?<p role="status">{challenge.lockedAt?'Entries locked':'Entries close'} {closingTime}.</p>
      :<p>{started?'Playoff play has begun.':'Opening entries fixes the starting matchups. Playoff play locks entries early.'}</p>}
    {!challenge?.lockedAt&&!started&&<form onSubmit={submit}>
      <label>Closing time (Eastern)<input type="datetime-local" required value={deadline}
        onChange={event=>setDeadline(event.target.value)} disabled={busy||disabled}/></label>
      <button type="submit" className="ui-button-primary" disabled={busy||disabled||!deadline}>
        {busy?'Saving…':challenge?'Update deadline':'Open Bracket Challenge'}
      </button>
    </form>}
    {error&&<p role="alert" className="playoff-error">{error}</p>}
  </section>;
}
