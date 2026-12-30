import {useState} from 'react';
import './TeamLogo.css';

function TeamCrest({name}) {
  const words = name.match(/[\p{L}\p{N}]+/gu) || [];
  const initials = words.length>1 ? words[0][0]+words[1][0] : words[0]?.slice(0,2);
  return <span className="team-logo-crest" aria-hidden="true">{initials?.toUpperCase()||'★'}</span>;
}

export default function TeamLogo({name,teamId,logoId}) {
  const [failed,setFailed] = useState(null);
  const src = teamId && logoId ? `/api/team-logos/${teamId}/${logoId}.png` : null;
  if (!src || failed===src) return <TeamCrest name={String(name||'')}/>;
  return <img className="team-logo-image" src={src} alt="" width="64" height="48"
    loading="lazy" decoding="async" onError={()=>setFailed(src)}/>;
}
