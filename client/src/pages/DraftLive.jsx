import { Fragment, useMemo, useState } from 'react';
import Select from 'react-select';
import { Check, ChevronDown, RotateCcw, Undo2, Redo2, X } from 'lucide-react';
import HeroDisplay from '../components/HeroDisplay';
import DraftEvidence from './DraftEvidence';
import DraftPickPrediction from './DraftPickPrediction';
import DraftShortlist from './DraftShortlist';
import { CORE_TRAITS, TRAITS, banImpact } from '../../../shared/draftModel.js';

const selectStyles = {
  control: base => ({ ...base, minHeight: 36, background: '#0b1424', borderColor: '#334155', boxShadow: 'none' }),
  menu: base => ({ ...base, background: '#111d30', border: '1px solid #334155', overflow: 'hidden' }),
  menuPortal: base => ({ ...base, zIndex: 1000 }),
  option: (base, state) => ({ ...base, padding: '7px 10px', background: state.isSelected ? '#1e3a5f' : state.isFocused ? '#182b43' : '#111d30', color: '#e2e8f0', fontSize: '.8rem' }),
  singleValue: base => ({ ...base, color: '#e2e8f0', maxWidth: '100%' }),
  input: base => ({ ...base, color: '#e2e8f0' }),
  placeholder: base => ({ ...base, color: '#94a3b8', fontSize: '.8rem' }),
  valueContainer: base => ({ ...base, padding: '2px 7px' }),
  dropdownIndicator: base => ({ ...base, padding: 5, color: '#94a3b8' }),
};

export default function DraftLive({ data, state, model, recommendationModel, action, busy, editing,
  heroId, playerId, heroes, onHeroChange, onPlayerChange, onEdit, onCancelEdit, onConfirm, onTravel, onClear, onPlan }) {
  const { config, board } = state;
  const [view, setView] = useState('recommendations');
  const names = useMemo(() => new Map(data.heroes.map(h => [h.id, h.name])), [data.heroes]);
  const options = useMemo(() => heroes.map(h => ({ value: h.id, label: h.name })), [heroes]);
  const activeIndex = editing ?? board.length;
  const sides = ['our', 'opponent'];
  const phases = useMemo(() => {
    const result = [], counts = { pick: 0, ban: 0 };
    for (const step of model.sequence) {
      if (result.at(-1)?.type !== step.type) result.push({ type: step.type,
        label: `${step.type === 'pick' ? 'Pick' : 'Ban'} phase ${++counts[step.type]}`, rows: [] });
      const rows = result.at(-1).rows, row = rows.at(-1);
      // Pair consecutive turns on opposite sides. Consecutive turns by the
      // same team start a new row, preserving the actual global action order.
      if (row?.length === 1 && row[0].side !== step.side) row.push(step);
      else rows.push([step]);
    }
    return result;
  }, [model.sequence]);
  const choices = recommendationModel.recommendations.filter(r => !board.some((entry, i) => i !== editing && entry.heroId === r.heroId)).slice(0, 5);
  const selected = Number(heroId);
  const impact = action?.type === 'ban' && selected
    ? banImpact(recommendationModel.pressure[action.side === 'our' ? 'opponent' : 'our'], selected) : null;
  const picker = () => <form className="dg-slot-editor" aria-label={`Choose ${action.type}`} onSubmit={e => { e.preventDefault(); if (selected && !busy) onConfirm(); }}>
    <Select inputId={`dg-live-hero-${activeIndex}`} instanceId={`dg-live-hero-${activeIndex}`} key={activeIndex}
      className="dg-hero-select" classNamePrefix="dg-select" aria-label="Search heroes"
      options={options} value={options.find(o => o.value === selected) || null} isDisabled={busy} isClearable
      onChange={option => onHeroChange(option ? String(option.value) : '')} styles={selectStyles}
      placeholder="Search hero…" noOptionsMessage={() => 'No available heroes'} maxMenuHeight={230}
      menuPortalTarget={typeof document === 'undefined' ? undefined : document.body} menuPosition="fixed"
      formatOptionLabel={option => <HeroDisplay heroId={option.value} heroName={option.label} iconSize={24} link={false} />} />
    <div className="dg-slot-actions">
      {action.type === 'pick' && <select aria-label="Assign player" value={playerId} disabled={busy} onChange={e => onPlayerChange(e.target.value)}>
        <option value="">Flex / unassigned</option>
        {config.lineups[action.side].filter(p => !board.some((entry, i) => i !== editing && model.sequence[i].side === action.side && model.sequence[i].type === 'pick' && entry.playerId === p.id))
          .map(p => <option key={p.id} value={p.id}>{data.players[p.id]?.name}{p.role ? ` · Pos ${p.role}` : ''}</option>)}
      </select>}
      <button type="submit" className="ui-button-primary" disabled={!selected || busy}><Check size={14} />{editing !== null ? 'Update' : action.type === 'pick' ? 'Pick' : 'Ban'}</button>
      {editing !== null && <button type="button" className="dg-icon-button" aria-label="Cancel edit" title="Cancel edit" onClick={onCancelEdit}><X size={15} /></button>}
    </div>
    {impact?.players.length > 0 && <small className="dg-ban-impact">{action.side === 'our' ? 'Opponent' : 'Your'} pool coverage {impact.before} → {impact.after}/5 · {impact.players.length} lose an option</small>}
  </form>;
  const actionCell = step => {
    const slot = board[step.index], current = step.index === activeIndex;
    const type = step.type === 'pick' ? 'Pick' : 'Ban';
    const inferred = model.assigned[step.side].assignments.find(p => p.heroId === slot?.heroId);
    const player = slot?.playerId ? data.players[slot.playerId]?.name : inferred ? `Flex · ${data.players[inferred.playerId]?.name}` : 'Flex';
    const props = { 'data-action-index': step.index, 'data-action-kind': step.type, 'data-side': step.side,
      style: { gridColumn: sides.indexOf(step.side) + 1, gridRow: 1 } };
    if (current) return <div {...props} className={`dg-ordered-action ${step.type === 'pick' ? 'dg-active-pick' : 'dg-active-ban-editor'}`} aria-current="step">
      <div className="dg-slot-heading"><strong><span className="dg-slot-number">{step.index + 1}</span> {type}</strong><small>{editing !== null ? 'Editing' : 'Current action'}</small></div>{picker()}
    </div>;
    return <button {...props} type="button" className={`dg-ordered-action dg-draft-slot dg-${step.type}-slot ${slot ? step.type === 'pick' ? 'dg-filled-slot' : 'dg-filled-ban' : ''}`}
      disabled={!slot || busy} onClick={() => onEdit(step.index)}
      aria-label={slot ? `Edit ${step.type} ${names.get(slot.heroId)}` : `${type} · action ${step.index + 1} · waiting`}
      title={`Action ${step.index + 1} · ${type}${slot ? ` · ${names.get(slot.heroId)}${step.type === 'pick' ? ` · ${player}` : ''}` : ''}`}>
      <span className="dg-slot-number">{step.index + 1}</span>{slot ? <>
        <HeroDisplay heroId={slot.heroId} heroName={names.get(slot.heroId)} iconSize={step.type === 'pick' ? 24 : 22} showName={false} link={false} />
        <span className="dg-picked-label"><strong>{names.get(slot.heroId)}</strong>{step.type === 'pick' && <small>{player}</small>}</span>
      </> : <span className="dg-empty-slot">{type}</span>}
    </button>;
  };

  return <div className="dg-live-grid">
    <section className="dg-panel dg-board-panel" aria-label="Practice draft">
      <div className="dg-board-heading">
        <div className="dg-draft-status" role="status" aria-live="polite">
          <strong className={`dg-phase-badge ${action ? `dg-phase-${action.type}` : 'dg-phase-finished'}`}>
            <span className="dg-phase-dot" />{action ? `${editing !== null ? 'Editing · ' : ''}${action.side === 'our' ? 'Your' : 'Opponent'} ${action.type}` : 'Draft complete'}
          </strong>
          <span>{action ? `${activeIndex + 1} / ${model.sequence.length}` : `${board.length} actions`}</span>
          {model.score === null && <span className="dg-warning">Assignment conflict</span>}
        </div>
        <div className="dg-controls">
          <button type="button" className="dg-icon-button" aria-label="Undo" title="Undo" disabled={!state.undo?.length || busy} onClick={() => onTravel('undo')}><Undo2 size={16} /></button>
          <button type="button" className="dg-icon-button" aria-label="Redo" title="Redo" disabled={!state.redo?.length || busy} onClick={() => onTravel('redo')}><Redo2 size={16} /></button>
          <button type="button" className="dg-icon-button" aria-label="Clear draft" title="Clear draft" disabled={!board.length || busy} onClick={onClear}><RotateCcw size={15} /></button>
        </div>
      </div>
      <progress className="dg-action-progress" max={model.sequence.length} value={board.length} aria-label="Draft progress" />
      <div className="dg-order-board" aria-label="Picks and bans in draft order">
        <div className="dg-order-row dg-order-teams">{sides.map(side => {
          const team = data.teams[side === 'our' ? config.ourTeam : config.opponentTeam];
          return <header key={side} data-side={side} className={`dg-team-heading dg-${side}-team ${action?.side === side ? 'dg-active-team' : ''}`}>
            <span>{side === 'our' ? 'Our team' : 'Opponent'}</span>
            <h3 title={team.name}>{team.name}</h3><small>{(side === 'our') === config.firstPick ? 'First pick' : 'Second pick'}</small>
          </header>;
        })}</div>
        {phases.map((phase, index) => <Fragment key={index}>
          <div className={`dg-order-phase dg-order-phase-${phase.type}`}>{phase.label}</div>
          {phase.rows.map((row, rowIndex) => <div className="dg-order-row" key={rowIndex}>
            {row.map(step => <Fragment key={step.index}>{actionCell(step)}</Fragment>)}
          </div>)}
        </Fragment>)}
        <div className="dg-order-row dg-order-analysis">{sides.map(side => {
          const pressure = model.pressure[side], composition = model.compositions[side];
          const covered = CORE_TRAITS.filter(t => composition.counts[t] > 0).length;
          return <details className="dg-team-analysis" key={side}><summary><span>Player pools <strong>{pressure.supported}/5</strong></span><span>{composition.unknown ? 'Traits unknown' : composition.total ? `${covered} capabilities` : 'No picks yet'}</span><ChevronDown size={12} /></summary>
            <DraftEvidence evidence={data.evidence?.teams?.[side]} />
            {model.needs[side].urgent.length > 0 && <p className="dg-warning dg-composition-warning">Still missing: {model.needs[side].urgent.join(', ')}.</p>}
            <p className="dg-muted">Recorded and captain-confirmed options per player; shared heroes count toward one player at a time.</p>
            <ul className="dg-pool-list">{pressure.players.map(p => <li key={p.id}><span>{data.players[p.id]?.name}</span><strong>{p.options}</strong></li>)}</ul>
            <div className="dg-chips">{TRAITS.filter(t => composition.counts[t]).map(t => <span key={t}>{t} ×{composition.counts[t]}</span>)}</div>
            <p className="dg-muted">{composition.unknown ? `${composition.unknown} picks have unclassified traits.` : composition.total ? `Missing: ${CORE_TRAITS.filter(t => !composition.counts[t]).join(', ') || 'all core traits covered'}.` : 'Composition updates as heroes are picked.'}</p>
          </details>;
        })}</div>
      </div>
      <details className="dg-assessment-evidence"><summary>Assessment & evidence</summary>
        <p className="dg-muted">Experimental assessment {model.score ?? 'unknown'}/100 · {model.confidence} evidence</p>
        {model.picks.our.length > 0 && model.picks.opponent.length > 0
          ? <p>Lineup baseline {model.baseline.score.toFixed(1)}/100 · Draft adjustment {model.draftDelta >= 0 ? '+' : ''}{model.draftDelta.toFixed(1)}</p>
          : <p>Pre-draft lineup baseline {model.baseline.score.toFixed(1)}/100. The combined assessment begins once both teams have a pick.</p>}
        <p className="dg-muted">The baseline uses these players' earlier league results. Draft adjustment separates hero specialization, practice, broader hero results, matchups, pairs, and known composition coverage.</p>
        {model.contributions.map(row => <p key={row.label}>{row.label}: {row.delta >= 0 ? '+' : ''}{row.delta.toFixed(1)}</p>)}
        {model.picks.our.length + model.picks.opponent.length > 0 ? <ul>{model.evidence.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
          : <p>No picks yet. Expand each team's history for roster evidence before drafting.</p>}
        {model.evidence.early && <p className="dg-muted">Early draft: evidence strength stays below High until six heroes are picked.</p>}
        <p className="dg-muted">Evidence strength is a heuristic index of sample support and coverage, not measured prediction accuracy. Missing hero profiles and unobserved matchups limit confidence. Draft assessment is not a win probability.</p></details>
    </section>
    <aside className="dg-panel dg-live-recommendations">
      <DraftShortlist data={data} state={state} action={action} onHeroChange={onHeroChange} onPlayerChange={onPlayerChange} busy={busy} onPlan={onPlan} />
      <details className="dg-experimental-tools"><summary>Experimental analysis</summary>
      <div className="dg-prediction-tabs" role="group" aria-label="Draft suggestions">
        <button type="button" aria-pressed={view === 'recommendations'} onClick={() => setView('recommendations')}>Recommendations</button>
        <button type="button" aria-pressed={view === 'likely'} onClick={() => setView('likely')}>Likely picks</button>
      </div>
      {view === 'likely' ? <DraftPickPrediction data={data} config={config} board={board} sequence={model.sequence} index={activeIndex} /> : <>
      <div className="dg-recommendation-heading"><h2>{action ? action.type === 'ban' ? 'Ban priorities' : 'Pick priorities' : 'Final assessment'}</h2>
      <span>{action ? action.side === 'our' ? 'Your action' : 'Opponent action' : 'Complete'}</span></div>
      {choices.map(rec => <article key={rec.heroId} className={`dg-recommendation ${selected === rec.heroId ? 'dg-recommendation-selected' : ''}`}>
        <button type="button" className="dg-rec-choice" aria-label={`Choose ${names.get(rec.heroId)}`} aria-pressed={selected === rec.heroId} disabled={busy || !action}
          onClick={() => { onHeroChange(String(rec.heroId)); onPlayerChange(''); }}>
          <HeroDisplay heroId={rec.heroId} heroName={names.get(rec.heroId)} iconSize={27} link={false} /><strong>{rec.priority}<small>/100</small></strong>
        </button>
        <div className="dg-rec-meta"><span>{data.players[rec.playerId]?.name}{rec.role ? ` · Pos ${rec.role}` : ''}</span><span className={`dg-evidence-${rec.confidence.toLowerCase()}`}>{rec.confidence} · {rec.evidence.score}/100 player evidence</span></div>
        <details><summary>{rec.headline}</summary><ul>{rec.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
          <p className="dg-muted">League evidence {rec.evidence.retainedLeague.toFixed(1)} retained games · fresh public evidence {rec.evidence.retainedPublic.toFixed(1)} retained games</p>
          {rec.cautions.map(caution => <p className="dg-recommendation-caution" key={caution}>{caution}</p>)}
        </details>
      </article>)}
      {action && !choices.length && <p className="dg-muted">No supported options for the current lineup and role constraints.</p>}
      {!action && <p className="dg-muted">Draft complete. Edit a pick or ban to explore a different option, or save an alternative.</p>}
      <p className="dg-rec-note">Select a suggestion to preview it, then confirm on the board. Priority scores rank options; they are not probabilities.</p>
      </>}
      </details>
    </aside>
  </div>;
}
