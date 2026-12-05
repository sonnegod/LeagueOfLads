import { useEffect, useState } from 'react';
import Select from 'react-select';
import { TRAITS } from '../../../../shared/draftModel.js';
import { request, selectStyles } from './api';

const toggle = (list, value) => list.includes(value) ? list.filter(v => v !== value) : [...list, value];

// League-wide settings only the site owner changes: hero positions/traits and patch carry-over.
export default function OwnerTools({ data, config, busy, report, onProfileSaved, onRefresh }) {
  const [heroId, setHeroId] = useState(data.heroes[0]?.id), profile = data.heroProfiles[heroId];
  const [roles, setRoles] = useState(profile?.roles || []), [tags, setTags] = useState(profile?.tags || []), [saving, setSaving] = useState(false);
  useEffect(() => { setRoles(profile?.roles || []); setTags(profile?.tags || []); }, [profile, heroId]);
  const [patch, setPatch] = useState(data.meta.current?.key || ''), [hero, setHero] = useState(0), [transfer, setTransfer] = useState('0'), [note, setNote] = useState('');
  const options = data.heroes.map(h => ({ value: h.id, label: h.name })), override = data.meta.overrides?.[`${patch}:${hero}`];
  async function saveProfile(event) {
    event.preventDefault(); setSaving(true);
    try { const result = await request(`/heroes/${heroId}`, { method: 'PUT', body: JSON.stringify({ roles, tags, patch: data.meta.current?.key }) }); onProfileSaved(heroId, result.profile); }
    catch (e) { report(e.message); } finally { setSaving(false); }
  }
  async function saveOverride(remove = false) {
    setSaving(true);
    try { await request(`/meta/${encodeURIComponent(patch)}`, { method: 'PUT', body: JSON.stringify({ heroId: Number(hero), transfer: remove ? null : Number(transfer), note }) }); await onRefresh(config); setNote(''); }
    catch (e) { report(e.message); } finally { setSaving(false); }
  }
  return <div className="dg-owner">
    <section className="dg-card"><header className="dg-card-header"><h3>Hero profiles</h3><span>patch {data.meta.current?.key || 'unknown'} · shared by every workspace</span></header>
      <p className="dg-muted">Positions help match picked heroes to players on the boards. Unclassified heroes fall back to who plays them most.</p>
      <Select inputId="dg-profile-hero" aria-label="Hero profile" styles={selectStyles} options={options} value={options.find(o => o.value === heroId) || null} onChange={v => v && setHeroId(v.value)} />
      <form onSubmit={saveProfile}>
        <fieldset><legend>Positions</legend><div className="dg-checks">{[1, 2, 3, 4, 5].map(role => <label key={role}>
          <input type="checkbox" checked={roles.includes(role)} onChange={() => setRoles(toggle(roles, role))} />Pos {role}</label>)}</div></fieldset>
        <fieldset><legend>Traits</legend><div className="dg-checks">{TRAITS.map(tag => <label key={tag}>
          <input type="checkbox" checked={tags.includes(tag)} onChange={() => setTags(toggle(tags, tag))} />{tag}</label>)}</div></fieldset>
        <button type="submit" className="ui-button-primary" disabled={busy || saving || !heroId || !data.meta.current}>{saving ? 'Saving…' : 'Save hero profile'}</button>
      </form>
    </section>
    <section className="dg-card"><header className="dg-card-header"><h3>Patch carry-over</h3><span>private overrides</span></header>
      <p className="dg-muted">How much of a hero’s older league history carries past a patch boundary in the background counts. Defaults: major patch 35%, minor 90%. Override a boundary when the league’s games say otherwise.</p>
      <div className="dg-table-scroll"><table className="dg-table"><thead><tr><th>Patch</th><th>Starts</th><th>League games</th></tr></thead><tbody>
        {data.meta.patches.slice(-8).reverse().map(p => <tr key={p.key}><td>{p.key}{p.major ? ' · major' : ''}</td><td>{p.startsAt.slice(0, 10)}</td><td>{data.meta.counts?.[p.key]?.games ?? 0}</td></tr>)}
      </tbody></table></div>
      <div className="dg-fields">
        <label>Boundary<select value={patch} onChange={e => setPatch(e.target.value)}>{data.meta.patches.slice().reverse().map(p => <option key={p.key} value={p.key}>{p.key} · {p.startsAt.slice(0, 10)}</option>)}</select></label>
        <label>Applies to<select value={hero} onChange={e => setHero(Number(e.target.value))}><option value={0}>All heroes</option>{data.heroes.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
        <label>Carried fraction<input type="number" min={0} max={1} step={0.05} value={transfer} onChange={e => setTransfer(e.target.value)} /></label>
        <label>Reason<input maxLength={300} value={note} onChange={e => setNote(e.target.value)} /></label>
      </div>
      <p className="dg-muted">{override ? `Saved override: ${override.transfer} · ${override.note}` : 'Using the default for this boundary.'}</p>
      <div className="dg-button-row">
        <button type="button" disabled={busy || saving || !patch || !note.trim() || transfer === ''} onClick={() => saveOverride()}>Save override</button>
        <button type="button" disabled={busy || saving || !override} onClick={() => saveOverride(true)}>Restore default</button>
      </div>
      {data.meta.stale && <p className="dg-warning">The patch calendar hasn’t been checked this week; a new boundary may be missing.</p>}
    </section>
  </div>;
}
