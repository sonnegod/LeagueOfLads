const VIEWS = { opponent: 'Scouting them', our: 'Scouting us', practice: 'Practice draft', live: 'Live game', owner: 'Owner tools', home: 'Plans list' };
const initials = name => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

// Who has this plan open right now, Discord style: avatar, name, and which view they are on.
export default function Presence({ people, live, selfId, lastChange }) {
  return <div className="dg-presence" aria-label="Who's here">
    <span className={`dg-presence-live${live ? ' is-live' : ''}`} title={live ? 'Live: teammates’ changes appear as they happen' : 'Reconnecting… changes still save'}>
      <i aria-hidden="true" />{live ? 'Live' : 'Offline'}</span>
    <ul>{people.map(p => <li key={p.id} title={`${p.name}${p.id === selfId ? ' (you)' : ''} · ${VIEWS[p.tab] || 'In the plan'}`}>
      <span className="dg-presence-avatar"><b aria-hidden="true">{initials(p.name)}</b>
        {p.avatar && <img src={p.avatar} alt="" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true; }} />}</span>
      <span className="dg-presence-name"><strong>{p.name}{p.id === selfId ? <small> (you)</small> : null}</strong><small>{VIEWS[p.tab] || 'In the plan'}</small></span>
    </li>)}</ul>
    {lastChange && <span className="dg-presence-change" role="status">{lastChange.name} made a change</span>}
  </div>;
}
