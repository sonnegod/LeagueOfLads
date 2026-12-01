import { useRef, useState } from 'react';
import Select from 'react-select';
import { Plus, Check, Copy } from 'lucide-react';
import HeroDisplay from '../components/HeroDisplay';
import { emptyDraftPlan, planBrief, placeDraftTarget, DRAFT_PLAN_SECTIONS, DRAFT_PLAN_PHASES, draftTargetSection } from '../../../shared/draftPlan.js';
import styles from '../utils/draftSelectStyles';
import DraftPlanMenu from './DraftPlanMenu';

const labels = DRAFT_PLAN_SECTIONS;
const dragType = 'application/x-lads-draft-hero';

export default function DraftPrep({ data, config, plan = emptyDraftPlan(), onChange, canEdit, onDraft, onRefresh, busy, report }) {
  const [side, setSide] = useState('opponent'), [copied, setCopied] = useState(''), [picker, setPicker] = useState(null);
  const [dragging, setDragging] = useState(null), [dropSection, setDropSection] = useState(null);
  const searchAnchor = useRef(null), dragged = useRef(false);
  const names = new Map(data.heroes.map(h => [h.id, h.name]));
  const heroOptions = data.heroes.map(h => ({ value: h.id, label: h.name }));
  const write = next => { if (canEdit) { onChange(next); setCopied(''); } };
  const add = (heroId, section, playerId = null, beforeHeroId) => write(placeDraftTarget(plan, config, heroId, section, { playerId, beforeHeroId }));
  const remove = heroId => write({ ...plan, targets: plan.targets.filter(t => t.heroId !== heroId) });
  const openPicker = (anchor, heroId, playerId = null) => {
    if (!canEdit || busy || dragged.current) return;
    setPicker(old => old?.heroId === heroId && old.anchor === anchor ? null : { anchor, heroId, playerId });
  };
  const dragProps = (heroId, playerId = null) => ({
    draggable: canEdit && !busy,
    onDragStart: event => {
      if (!canEdit || busy) { event.preventDefault(); return; }
      event.dataTransfer.clearData(); event.dataTransfer.setData(dragType, JSON.stringify({ heroId, playerId }));
      event.dataTransfer.effectAllowed = 'copyMove'; dragged.current = true; setDragging(heroId); setPicker(null);
    },
    onDragEnd: () => { setDragging(null); setDropSection(null); setTimeout(() => { dragged.current = false; }, 0); },
  });
  function drop(event, section, beforeHeroId) {
    if (!canEdit || busy || !event.dataTransfer.types.includes(dragType)) return;
    event.preventDefault(); event.stopPropagation(); setDragging(null); setDropSection(null);
    try { const row = JSON.parse(event.dataTransfer.getData(dragType)); if (names.has(row.heroId)) add(row.heroId, section, row.playerId, beforeHeroId); }
    catch { /* Ignore unrelated or malformed drag payloads. */ }
  }
  const pool = (playerId, heroId, excluded = false) => {
    const old = plan.pools[playerId] || { include: [], exclude: [] }, key = excluded ? 'exclude' : 'include', other = excluded ? 'include' : 'exclude';
    write({ ...plan, pools: { ...plan.pools, [playerId]: { [key]: old[key].includes(heroId) ? old[key].filter(h => h !== heroId) : [...old[key], heroId], [other]: old[other].filter(h => h !== heroId) } } });
  };
  async function copy() {
    try { const brief = planBrief(data, config, plan); await navigator.clipboard.writeText(brief); setCopied(brief); } catch { report('Could not copy the plan. Check browser clipboard access and try again.'); }
  }
  const chip = (heroId, playerId, caption, confirmed = false) => <button key={heroId} type="button" data-hero-id={heroId} aria-pressed={plan.targets.some(t => t.heroId === heroId)} aria-haspopup="menu"
    aria-expanded={picker?.heroId === heroId} className={`dg-scout-hero${confirmed ? ' dg-captain-confirmed' : ''}`} {...dragProps(heroId, playerId)}
    title={`${names.get(heroId)} · ${caption}${canEdit ? ' · Choose a plan section' : ''}`} disabled={!canEdit || busy}
    onClick={event => openPicker(event.currentTarget, heroId, playerId)}>
    <HeroDisplay heroId={heroId} heroName={names.get(heroId)} iconSize={25} showName={false} link={false} />
    <span><strong>{names.get(heroId)}</strong><small>{caption}</small></span>{canEdit && (plan.targets.some(t => t.heroId === heroId) ? <Check size={13} /> : <Plus size={13} />)}
  </button>;
  const profile = data.teamDraftProfiles?.[side];
  const selectedTarget = plan.targets.find(t => t.heroId === picker?.heroId);
  return <div className="dg-prep-workspace">
    <section className="dg-opponent-brief">
      <div className="dg-brief-toolbar"><div className="ui-tabs"><button className="ui-tab" aria-pressed={side === 'opponent'} onClick={() => setSide('opponent')}>Opponent</button><button className="ui-tab" aria-pressed={side === 'our'} onClick={() => setSide('our')}>Our team</button></div>
        <div className="dg-controls"><button type="button" onClick={() => document.getElementById('draft-plan').scrollIntoView({ behavior: 'smooth', block: 'start' })}>Plan · {plan.targets.length}</button><button disabled={busy || !canEdit} onClick={onRefresh}>Refresh scouting</button></div></div>
      <div className="dg-brief-heading"><h2>{data.teams[side === 'our' ? config.ourTeam : config.opponentTeam].name}</h2>
        <span className="dg-muted">{profile?.games || 0} games with 3+ selected players</span></div>
      <p className="dg-muted dg-brief-help">League comfort spans recorded roles and patches; recent public practice is shown separately. Select a hero to choose a plan section, or drag it into the plan.</p>
      <div className="dg-scout-roster">{config.lineups[side].map(slot => {
        const player = data.players[slot.id], override = side === 'our' ? plan.pools[slot.id] : null;
        const league = player.heroes.filter(h => !override?.exclude.includes(h.id)).slice(0, 3);
        const recent = player.publicHeroes.filter(h => (h.recentGames ?? h.recentPracticeGames ?? 0) > 0)
          .sort((a, b) => (b.recentGames ?? b.recentPracticeGames) - (a.recentGames ?? a.recentPracticeGames)).slice(0, 3);
        return <article className="dg-panel dg-scout-player" key={slot.id}>
          <header><span className="dg-position">{slot.role ? `Pos ${slot.role}` : 'Flex'}</span><h3>{player.name}</h3><a href={`https://www.dotabuff.com/players/${slot.id}`} target="_blank" rel="noreferrer">Dotabuff ↗</a></header>
          <div className="dg-scout-pool"><h4>League comfort <span>{player.games} games</span></h4>
            <div className="dg-scout-heroes">{league.map(h => chip(h.id, slot.id, `${h.games} games · ${h.wins} wins`))}
              {override?.include.filter(id => !league.some(h => h.id === id)).map(id => chip(id, slot.id, 'Captain confirmed', true))}</div>
            {!league.length && !override?.include.length && <p className="dg-muted">No recorded league pool.</p>}</div>
          <div className="dg-scout-pool"><h4>Recent public practice <span>14 days</span></h4>
            <div className="dg-scout-heroes">{recent.map(h => chip(h.id, slot.id, h.recentGames === undefined ? 'Recently observed' : `${h.recentGames} games`))}</div>
            {!recent.length && <p className="dg-muted">No recent games observed.</p>}
            <small className={`dg-source-note${!player.publicFresh ? ' dg-warning' : ''}`}>{player.publicFresh ? 'Collection current' : 'Collection stale or unverified'}{player.lastPublicSuccessAt ? ` · ${new Date(player.lastPublicSuccessAt).toLocaleDateString()}` : ''}</small></div>
          {side === 'our' && <details className="dg-pool-adjust"><summary>Our pool notes</summary>
            <p className="dg-muted">Confirm comfort heroes or hide them from our shortlist. These pool notes carry into new plans for this workspace; historical results stay unchanged.</p>
            <Select aria-label={`Confirm comfort hero for ${player.name}`} styles={styles} options={heroOptions} value={null} isDisabled={!canEdit || busy}
              placeholder="Confirm a comfort hero…" onChange={v => v && pool(slot.id, v.value)} />
            <Select aria-label={`Hide hero for ${player.name}`} styles={styles} options={heroOptions.filter(h => !override?.exclude.includes(h.value))} value={null} isDisabled={!canEdit || busy}
              placeholder="Hide a hero from our pool…" onChange={v => v && pool(slot.id, v.value, true)} />
            <div className="dg-pool-toggles">{override?.exclude.map(id => <button key={id} type="button" disabled={!canEdit || busy} onClick={() => pool(slot.id, id, true)}>Restore {names.get(id)}</button>)}</div>
            {override?.include.map(id => <button type="button" key={id} disabled={!canEdit || busy} onClick={() => pool(slot.id, id)}>Remove confirmation: {names.get(id)}</button>)}
          </details>}
        </article>;
      })}</div>
      <section className="dg-panel dg-roster-habits"><h3>Repeated roster picks</h3><p className="dg-muted">Selected players together, including games under other team IDs.</p>
        <div className="dg-habit-heroes">{Object.entries(profile?.heroes || {}).sort((a, b) => b[1].weight - a[1].weight).slice(0, 8)
          .map(([id, h]) => chip(Number(id), null, `${h.picks} roster games`))}</div>
        {!profile?.games && <p className="dg-muted">No shared roster history yet. Use the individual player pools above.</p>}</section>
    </section>
    <aside id="draft-plan" className="dg-panel dg-plan-editor" aria-label="Match preparation plan">
      <header><h2>Draft plan</h2><button type="button" onClick={copy}><Copy size={14} />{copied === planBrief(data, config, plan) ? 'Copied' : 'Copy brief'}</button></header>
      <label>What do we want to play?<textarea rows={3} maxLength={2000} value={plan.goals} disabled={!canEdit} placeholder="Our opening, win condition, or main priority…" onChange={e => write({ ...plan, goals: e.target.value })} /></label>
      <div className="dg-plan-add" ref={searchAnchor}>
        <Select aria-label="Add hero to plan" styles={styles} options={heroOptions} value={null} isDisabled={!canEdit || busy || plan.targets.length >= 30} placeholder="Find a hero…" onChange={v => v && openPicker(searchAnchor.current, v.value)} /></div>
      <p className="dg-plan-help">Drag icons between sections. Click a planned icon to remove it.</p>
      {['pick', 'ban'].map(kind => <section className={`dg-plan-group dg-plan-${kind}`} key={kind}>
        <h3>{kind === 'pick' ? 'Picks' : 'Bans'}<span>{plan.targets.filter(t => draftTargetSection(t).startsWith(`${kind}-`)).length}</span></h3>
        <div className="dg-plan-phases">{Object.entries(DRAFT_PLAN_PHASES).map(([phase, label]) => { const key = `${kind}-${phase}`; return <section className={`dg-plan-category${dropSection === key ? ' dg-plan-drop-active' : ''}`} key={key} data-plan-section={key}
        onDragOver={event => { if (canEdit && !busy && event.dataTransfer.types.includes(dragType)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropSection(key); } }}
        onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropSection(null); }} onDrop={event => drop(event, key)}>{label && <h4>{label}<span>{plan.targets.filter(t => draftTargetSection(t) === key).length}</span></h4>}
        <div className="dg-plan-icon-list">{plan.targets.filter(t => draftTargetSection(t) === key).map(row => <button
          key={row.heroId} type="button" className={`dg-plan-hero-icon${dragging === row.heroId ? ' dg-plan-dragging' : ''}`} disabled={!canEdit || busy}
          {...dragProps(row.heroId, row.playerId)} onDrop={event => drop(event, key, row.heroId)}
          title={`${names.get(row.heroId)}${canEdit ? ' · Click to remove' : ''}`}
          data-hero-id={row.heroId} aria-label={`Remove ${names.get(row.heroId)} from ${labels[key].toLowerCase()}`}
          onClick={() => { if (!dragged.current) remove(row.heroId); }}>
          <HeroDisplay heroId={row.heroId} heroName={names.get(row.heroId)} iconSize={32} showName={false} link={false} />
        </button>)}</div>
        {!plan.targets.some(t => draftTargetSection(t) === key) && <p className="dg-muted dg-plan-empty">{canEdit ? 'Drop heroes here' : 'No heroes pinned.'}</p>}</section>; })}</div></section>)}
      <label>Team notes<textarea rows={3} maxLength={4000} value={plan.notes} disabled={!canEdit} placeholder="Lane plans, combinations, things to watch…" onChange={e => write({ ...plan, notes: e.target.value })} /></label>
      <button type="button" className="ui-button-primary" onClick={onDraft}>Practice draft</button>
      {!canEdit && <p className="dg-muted">View only · the workspace editor manages this plan.</p>}
    </aside>
    {picker && canEdit && !busy && <DraftPlanMenu key={picker.heroId} heroId={picker.heroId} heroName={names.get(picker.heroId)} anchor={picker.anchor}
      currentSection={selectedTarget && draftTargetSection(selectedTarget)}
      onChoose={section => { add(picker.heroId, section, picker.playerId); setPicker(null); }}
      onRemove={() => { remove(picker.heroId); setPicker(null); }} onClose={() => setPicker(null)} />}
  </div>;
}
