import { useEffect, useState } from 'react';
import { request } from './api';

// Read-only: everyone this team's roster gives access to. Access is provisioned per team by the
// site manager and follows the roster, so there is nothing to manage here.
export default function WorkspaceAccess({ workspace, report }) {
  const [members, setMembers] = useState(null);
  useEffect(() => {
    let active = true;
    request(`/workspaces/${workspace.id}/members`).then(r => { if (active) setMembers(r.members); }).catch(e => { if (active) report(e.message); });
    return () => { active = false; };
  }, [workspace.id, report]);
  return <section className="dg-card dg-access"><header className="dg-card-header"><h3>Team access</h3>
    <span>{members ? `${members.length} ${members.length === 1 ? 'player' : 'players'}` : ''}</span></header>
    <p className="dg-muted">{workspace.active ? 'Everyone on the team roster can open and edit these plans. The site manager grants access per team for the active season; it changes with the roster.'
      : 'Access is off for this team: the season has ended or the site manager turned it off. Plans are kept.'}</p>
    {members && <div className="dg-tags">{members.map(m => <span key={m.id}>{m.name}</span>)}</div>}
    {members && !members.length && <p className="dg-muted">Nobody has access right now.</p>}
  </section>;
}
