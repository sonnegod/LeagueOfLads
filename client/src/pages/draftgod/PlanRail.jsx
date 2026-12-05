import { useRef, useState } from 'react';
import Select from 'react-select';
import { Check, Copy } from 'lucide-react';
import { DRAFT_PLAN_PHASES, draftTargetSection, planBrief } from '../../../../shared/draftPlan.js';
import HeroChip from './HeroChip';
import { useWorkspace, DRAG_TYPE } from './workspace';
import { selectStyles } from './api';

// The match plan, on the right of every view. In practice and live drafts, planned heroes
// that are already taken are dimmed (picks) or crossed out (bans).
export default function PlanRail({ plan, onChange, taken = new Map(), currentSection = null, report }) {
  const { data, config, canEdit, busy, openMenu, dropHero, planDrag } = useWorkspace();
  const [dropSection, setDropSection] = useState(null), [copied, setCopied] = useState('');
  const searchAnchor = useRef(null);
  const editable = canEdit && !busy;
  const heroOptions = data.heroes.map(h => ({ value: h.id, label: h.name }));
  const write = next => { if (editable) { onChange(next); setCopied(''); } };
  async function copy() {
    try { const brief = planBrief(data, config, plan); await navigator.clipboard.writeText(brief); setCopied(brief); }
    catch { report('Could not copy the plan. Check browser clipboard access and try again.'); }
  }
  const zone = key => ({
    onDragOver: event => { if (editable && event.dataTransfer.types.includes(DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropSection(key); } },
    onDragLeave: event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropSection(null); },
    onDrop: event => { setDropSection(null); dropHero(event, key); },
  });
  const takenLabel = row => row ? `${row.side === 'our' ? 'Our' : 'Their'} ${row.type}` : '';
  return <aside className={`dg-rail${planDrag ? ' dg-rail-dragging' : ''}`} aria-label="Match plan">
    <header className="dg-rail-header"><h2>Draft plan</h2>
      <button type="button" onClick={copy}>{copied && copied === planBrief(data, config, plan) ? <Check size={14} /> : <Copy size={14} />}{copied && copied === planBrief(data, config, plan) ? 'Copied' : 'Copy brief'}</button></header>
    <label className="dg-rail-field">Game plan<textarea rows={2} maxLength={2000} value={plan.goals} disabled={!editable}
      placeholder="Our opening, win condition, or main priority…" onChange={e => write({ ...plan, goals: e.target.value })} /></label>
    {editable && <div className="dg-rail-search" ref={searchAnchor}>
      <Select aria-label="Add hero to plan" styles={selectStyles} options={heroOptions} value={null} isDisabled={plan.targets.length >= 30}
        placeholder={plan.targets.length >= 30 ? 'Plan is full (30 heroes)' : 'Find a hero to plan…'} onChange={v => v && openMenu(searchAnchor.current, v.value)} />
    </div>}
    {['pick', 'ban'].map(kind => <section className={`dg-rail-group dg-rail-${kind}`} key={kind}>
      <h3>{kind === 'pick' ? 'Picks' : 'Bans'}<span>{plan.targets.filter(t => draftTargetSection(t).startsWith(`${kind}-`)).length}</span></h3>
      <div className="dg-rail-phases">{Object.entries(DRAFT_PLAN_PHASES).map(([phase, label]) => {
        const key = `${kind}-${phase}`, rows = plan.targets.filter(t => draftTargetSection(t) === key);
        return <section key={key} data-plan-section={key} {...zone(key)}
          className={`dg-rail-section${dropSection === key ? ' dg-drop-active' : ''}${currentSection === key ? ' dg-rail-current' : ''}`}>
          <h4>{label}<span>{rows.length}</span></h4>
          <div className="dg-rail-icons">{rows.map(row => {
            const state = taken.get(row.heroId);
            return <span key={row.heroId} onDragOver={zone(key).onDragOver} onDrop={event => { setDropSection(null); dropHero(event, key, row.heroId); }}>
              <HeroChip heroId={row.heroId} playerId={row.playerId} variant="icon" fromPlan status={state ? `taken-${state.type}` : ''}
                label={[takenLabel(state), row.playerId ? data.players[row.playerId]?.name : ''].filter(Boolean).join(' · ')} />
            </span>;
          })}</div>
          {!rows.length && <p className="dg-rail-empty">{editable ? 'Drop heroes here' : 'None'}</p>}
        </section>;
      })}</div>
    </section>)}
    <label className="dg-rail-field">Team notes<textarea rows={3} maxLength={4000} value={plan.notes} disabled={!editable}
      placeholder="Lane plans, combinations, things to watch…" onChange={e => write({ ...plan, notes: e.target.value })} /></label>
    {!canEdit && <p className="dg-muted dg-rail-note">View only · the workspace editor manages this plan.</p>}
  </aside>;
}
