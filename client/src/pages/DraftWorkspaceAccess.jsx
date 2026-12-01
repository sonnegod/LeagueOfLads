import { useEffect, useState } from 'react';
import AsyncSelect from 'react-select/async';
import draftSelectStyles from '../utils/draftSelectStyles';

export default function DraftWorkspaceAccess({ workspaceId, request, report, onUpdated }) {
  const [members, setMembers] = useState([]), [player, setPlayer] = useState(null), [role, setRole] = useState('viewer'), [busy, setBusy] = useState(false);
  useEffect(() => { let active = true; request(`/workspaces/${workspaceId}/members`).then(r => { if (active) setMembers(r.members); }).catch(e => { if (active) report(e.message); }); return () => { active = false; }; }, [workspaceId, request, report]);
  async function save(id, nextRole) {
    setBusy(true);
    try { setMembers((await request(`/workspaces/${workspaceId}/members`, { method: 'PUT', body: JSON.stringify({ playerId: id, role: nextRole }) })).members); setPlayer(null); await onUpdated(); }
    catch (e) { report(e.message); } finally { setBusy(false); }
  }
  return <details className="dg-panel dg-workspace-access"><summary>Team access</summary><p className="dg-muted">Only invited players can open this workspace. One designated editor can change plans; other members can view and copy them. The site owner retains management access.</p>
    <div className="dg-access-add"><AsyncSelect styles={draftSelectStyles} aria-label="Invite player" value={player} onChange={setPlayer} isDisabled={busy} cacheOptions placeholder="Find a player to invite…"
      loadOptions={async search => search.trim().length < 2 ? [] : (await request(`/players?search=${encodeURIComponent(search)}`)).players.map(p => ({ value: p.id, label: `${p.name} (${p.id})` }))} />
      <select aria-label="Invitation access" value={role} onChange={e => setRole(e.target.value)}><option value="viewer">Viewer</option><option value="editor">Editor</option></select><button disabled={!player || busy} onClick={() => save(player.value, role)}>Add member</button></div>
    {members.map(member => <div className="dg-access-member" key={member.id}><span>{member.name}</span><select aria-label={`Access for ${member.name}`} value={member.role} disabled={busy} onChange={e => save(member.id, e.target.value)}><option value="viewer">Viewer</option><option value="editor">Editor</option></select><button disabled={busy} onClick={() => save(member.id, 'remove')}>Remove</button></div>)}
    {!members.length && <p className="dg-muted">Private to the site owner until members are added.</p>}
  </details>;
}
