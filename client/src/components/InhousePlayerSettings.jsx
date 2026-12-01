import {useState, useSyncExternalStore} from 'react';
import InhouseRoleFields from './InhouseRoleFields';
import {readySoundEnabled, readySoundVolume, subscribeReadySound, setReadySoundEnabled, setReadySoundVolume, playInhouseReadySound} from '../utils/inhouseReadySound';

export default function InhousePlayerSettings({profile, reserved, busy, run}) {
  const [roles, setRoles] = useState(profile.roles), [offRole, setOffRole] = useState(profile.offRole), [saved, setSaved] = useState(false);
  const soundEnabled = useSyncExternalStore(subscribeReadySound, readySoundEnabled), [soundStatus, setSoundStatus] = useState('');
  const volume = useSyncExternalStore(subscribeReadySound, readySoundVolume);
  async function save(event) {
    event.preventDefault();
    if (await run('/inhouses/preferences', 'PUT', {roles, offRole})) setSaved(true);
  }
  return <section className="inhouse-card inhouse-player-settings"><h2>Role preferences</h2>
    <p className="inhouse-muted">Select your preferred positions, then put them in order. Leave the list empty and accept other positions to fill any role.</p>
    <form onSubmit={save} className="inhouse-preferences">
      <InhouseRoleFields roles={roles} offRole={offRole} onRolesChange={value => {setRoles(value); setSaved(false);}}
        onOffRoleChange={value => {setOffRole(value); setSaved(false);}} disabled={busy || reserved} />
      {reserved ? <p>Your preferences are locked until your current inhouse completes or is cancelled.</p>
        : <div><button className="inhouse-primary" type="submit" disabled={busy || !roles.length && !offRole}>Save preferences</button></div>}
      {saved && <p role="status">Preferences saved.</p>}
    </form>
    <div className="inhouse-sound-settings"><div className="inhouse-actions">
      <label className="inhouse-check"><input type="checkbox" checked={soundEnabled} onChange={e => { setReadySoundEnabled(e.target.checked); setSoundStatus(''); }} />Ready check sound</label>
      <button type="button" disabled={!soundEnabled || volume === 0} onClick={async () => { setSoundStatus(await playInhouseReadySound() ? 'Playing ready sound.' : 'Sound could not play. Check your browser’s sound settings.'); }}>Test sound</button>
    </div><label className="inhouse-sound-volume"><span>Volume <output>{Math.round(volume * 100)}%</output></span>
      <input type="range" min="0" max="100" step="1" value={Math.round(volume * 100)} disabled={!soundEnabled} aria-label="Ready check sound volume"
        aria-valuetext={`${Math.round(volume * 100)} percent`} onChange={e => { setReadySoundVolume(Number(e.target.value) / 100); setSoundStatus(''); }} />
    </label><p className="inhouse-muted">Dota match-ready sound when your queue pops. Saved for this browser.</p>
      {soundStatus && <p role="status" className="inhouse-muted">{soundStatus}</p>}
    </div>
  </section>;
}
