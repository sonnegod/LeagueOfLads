import {useEffect,useState} from 'react';
import {inhouseRequest,useInhouseNow} from '../hooks/useInhouses';
import './InhouseQueueCheck.css';

export default function InhouseQueueCheck({deadline,refresh}) {
  const [busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[error,setError]=useState('');
  const now=useInhouseNow();
  const seconds=Math.max(0,Math.ceil((deadline-now)/1000));
  const expired=seconds===0;

  useEffect(()=>{
    if(confirmed||expired)return;
    const original=document.title;
    const title=`Inhouse queue check · ${original}`;
    document.title=title;
    return()=>{if(document.title===title)document.title=original;};
  },[confirmed,expired]);

  async function confirm() {
    setBusy(true);
    setError('');
    try {
      await inhouseRequest('/inhouses/queue/confirm',{method:'POST',body:JSON.stringify({deadline})});
      setConfirmed(true);
    }catch(cause){
      setError(cause.message);
    }finally{
      setBusy(false);
      refresh();
    }
  }

  if(confirmed)return null;
  return <section className="inhouse-queue-check" aria-label="Inhouse queue check">
    <div role="status"><strong>{expired?'Queue check expired':'Still here?'}</strong>
      <p>{expired?'You can rejoin from Inhouses.':'Confirm within two minutes to keep your place in the inhouse queue.'}</p>
    </div>
    <div className="inhouse-queue-check-actions">
      <span aria-label="Time remaining">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>
      <button className="ui-button-primary" type="button" disabled={busy||expired} onClick={confirm}>
        {busy?'Confirming…':'Keep my place'}
      </button>
    </div>
    {error&&<p role="alert">{error}</p>}
  </section>;
}
