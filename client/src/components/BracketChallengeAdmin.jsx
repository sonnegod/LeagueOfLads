import {useState} from 'react';
import './BracketChallenge.css';

export default function BracketChallengeAdmin({data,started,disabled,onChange}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const challenge=data.challenge;
  const correctionsOpen=Boolean(challenge?.editableMatchIds?.length);
  async function update(close) {
    if(close&&!window.confirm(correctionsOpen?'Close crossover edits now? Entrants will no longer be able to revise their picks.'
      :'Close entries now? Saved picks will become public and players can no longer edit them.'))return;
    setBusy(true);setError('');
    try {
      const path=close?'/api/admin/playoffChallenge/close':'/api/admin/playoffChallenge';
      const response=await fetch(path,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({leagueId:data.leagueId,revision:data.revision}),
      });
      const value=await response.json();
      if(!response.ok)throw Error(value.error||'Unable to save the challenge.');
      onChange(value.challenge);
    } catch(cause) {setError(cause.message);}
    finally {setBusy(false);}
  }
  const lockedTime=challenge?.lockedAt&&new Intl.DateTimeFormat('en-US',{
    timeZone:'America/New_York',month:'short',day:'numeric',year:'numeric',
    hour:'numeric',minute:'2-digit',timeZoneName:'short',
  }).format(new Date(challenge.lockedAt));
  return <section className="challenge-admin">
    <h3>Bracket Challenge</h3>
    {challenge?<p role="status">{correctionsOpen?'Only LB11–LB14 and the grand final are open for existing entrants. Edits close when LB11 or LB12 starts.'
      :lockedTime?`Entries closed ${lockedTime}.`:'Entries are open until the first playoff game starts or you close them.'}</p>
      :<p>{started?'Playoff play has begun.':'Opening entries fixes the starting matchups.'}</p>}
    {challenge&&(!lockedTime||correctionsOpen)&&<button type="button" className="challenge-admin-action" disabled={busy} onClick={()=>update(true)}>
      {busy?'Closing…':correctionsOpen?'Close crossover edits':'Close entries'}
    </button>}
    {!challenge&&!started&&<button type="button" className="ui-button-primary challenge-admin-action" disabled={busy||disabled} onClick={()=>update(false)}>
      {busy?'Opening…':'Open Bracket Challenge'}
    </button>}
    {error&&<p role="alert" className="playoff-error">{error}</p>}
  </section>;
}
