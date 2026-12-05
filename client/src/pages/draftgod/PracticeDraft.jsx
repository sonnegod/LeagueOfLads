import { Fragment, useEffect, useMemo, useState } from 'react';
import Select from 'react-select';
import { Check, RotateCcw, Undo2, Redo2, X } from 'lucide-react';
import HeroDisplay from '../../components/HeroDisplay';
import WhoIsLeft from './WhoIsLeft';
import { useWorkspace } from './workspace';
import { teamOf, SIDES } from './scouting';
import { selectStyles } from './api';

// Captain's Mode board in draft order. Fill it from the search on the current action, or from
// any hero's menu ("Ban now" / "Pick for …"). Click a filled slot to change it.
export default function PracticeDraft({ state, model, onBoard, onTravel, setQuickAction }) {
  const { data, config, names, canEdit, busy } = useWorkspace();
  const { board } = state, editable = canEdit && !busy;
  const [editing, setEditing] = useState(null), [heroId, setHeroId] = useState(''), [playerId, setPlayerId] = useState('');
  const activeIndex = editing ?? board.length, action = model.sequence[activeIndex] || null;
  const used = useMemo(() => new Set(board.filter((_, i) => i !== editing).map(row => row.heroId)), [board, editing]);
  const options = useMemo(() => data.heroes.filter(h => !used.has(h.id)).map(h => ({ value: h.id, label: h.name })), [data.heroes, used]);
  const phases = useMemo(() => {
    const result = [], counts = { pick: 0, ban: 0 };
    for (const step of model.sequence) {
      if (result.at(-1)?.type !== step.type) result.push({ type: step.type, label: `${step.type === 'pick' ? 'Pick' : 'Ban'} phase ${++counts[step.type]}`, rows: [] });
      const rows = result.at(-1).rows, row = rows.at(-1);
      // Pair consecutive turns on opposite sides; consecutive turns by one team start a new row.
      if (row?.length === 1 && row[0].side !== step.side) row.push(step); else rows.push([step]);
    }
    return result;
  }, [model.sequence]);
  const reset = () => { setEditing(null); setHeroId(''); setPlayerId(''); };
  const takenPlayers = side => new Set(board.filter((entry, i) => i !== editing && model.sequence[i]?.side === side && model.sequence[i]?.type === 'pick' && entry.playerId).map(entry => entry.playerId));
  function apply(hero, player = null) {
    if (!action || !hero || !editable) return;
    const entry = { heroId: Number(hero), playerId: action.type === 'pick' ? Number(player) || null : null };
    const next = [...board]; if (editing !== null) next[editing] = entry; else next.push(entry);
    if (onBoard(next)) reset();
  }
  // Hero menus anywhere on the page can fill the current action.
  useEffect(() => {
    if (!action || !editable) { setQuickAction(null); return undefined; }
    setQuickAction({ build: (hero, player) => {
      if (used.has(hero)) return null;
      const lineup = config.lineups[action.side], own = action.type === 'pick' && lineup.some(p => p.id === player) && !takenPlayers(action.side).has(player);
      const who = action.side === 'our' ? 'us' : teamOf(data, config, 'opponent').name;
      return { label: action.type === 'ban' ? `Ban now (${action.side === 'our' ? 'our ban' : `${who}’s ban`})` : `Pick for ${own ? data.players[player]?.name : who}`,
        run: () => apply(hero, own ? player : null) };
    } });
    return () => setQuickAction(null);
  });
  const picks = useMemo(() => Object.fromEntries(SIDES.map(side => [side, board.flatMap((entry, i) => {
    const step = model.sequence[i];
    if (!step || step.side !== side || step.type !== 'pick' || i === editing) return [];
    const inferred = model.assigned[side].assignments.find(a => a.heroId === entry.heroId);
    return [{ heroId: entry.heroId, playerId: entry.playerId || inferred?.playerId || null }];
  })])), [board, model, editing]);

  const picker = () => <form className="dg-slot-editor" aria-label={`Choose ${action.type}`} onSubmit={e => { e.preventDefault(); apply(heroId, playerId); }}>
    <Select inputId={`dg-hero-${activeIndex}`} instanceId={`dg-hero-${activeIndex}`} key={activeIndex} className="dg-hero-select" classNamePrefix="dg-select" aria-label="Search heroes"
      options={options} value={options.find(o => o.value === Number(heroId)) || null} isDisabled={!editable} isClearable autoFocus={editing !== null}
      onChange={option => setHeroId(option ? String(option.value) : '')} styles={selectStyles} placeholder="Search hero…" noOptionsMessage={() => 'No available heroes'}
      maxMenuHeight={230} menuPortalTarget={typeof document === 'undefined' ? undefined : document.body} menuPosition="fixed"
      formatOptionLabel={option => <HeroDisplay heroId={option.value} heroName={option.label} iconSize={24} link={false} />} />
    <div className="dg-slot-actions">
      {action.type === 'pick' && <select aria-label="Assign player" value={playerId} disabled={!editable} onChange={e => setPlayerId(e.target.value)}>
        <option value="">Player · auto</option>
        {config.lineups[action.side].filter(p => !takenPlayers(action.side).has(p.id)).map(p => <option key={p.id} value={p.id}>{data.players[p.id]?.name}{p.role ? ` · Pos ${p.role}` : ''}</option>)}
      </select>}
      <button type="submit" className="ui-button-primary" disabled={!heroId || !editable}><Check size={14} />{editing !== null ? 'Update' : action.type === 'pick' ? 'Pick' : 'Ban'}</button>
      {editing !== null && <button type="button" className="dg-icon-button" aria-label="Cancel edit" title="Cancel edit" onClick={reset}><X size={15} /></button>}
    </div>
  </form>;
  const cell = step => {
    const slot = board[step.index], current = step.index === activeIndex, type = step.type === 'pick' ? 'Pick' : 'Ban';
    const inferred = model.assigned[step.side].assignments.find(p => p.heroId === slot?.heroId);
    const player = slot?.playerId ? data.players[slot.playerId]?.name : inferred ? data.players[inferred.playerId]?.name : '';
    const props = { 'data-action-index': step.index, 'data-side': step.side, style: { gridColumn: SIDES.indexOf(step.side) + 1, gridRow: 1 } };
    if (current && action) return <div {...props} className={`dg-slot dg-slot-active dg-slot-active-${step.type}`} aria-current="step">
      <div className="dg-slot-heading"><strong><span className="dg-slot-number">{step.index + 1}</span> {type}</strong><small>{editing !== null ? 'Editing' : 'Now'}</small></div>{picker()}
    </div>;
    return <button {...props} type="button" className={`dg-slot dg-slot-${step.type}${slot ? ' dg-slot-filled' : ''}`} disabled={!slot || !editable}
      onClick={() => { setEditing(step.index); setHeroId(String(slot.heroId)); setPlayerId(String(slot.playerId || '')); }}
      aria-label={slot ? `Change ${step.type} ${names.get(slot.heroId)}` : `${type} ${step.index + 1}, waiting`}
      title={`Action ${step.index + 1} · ${type}${slot ? ` · ${names.get(slot.heroId)}${player ? ` · ${player}` : ''}` : ''}`}>
      <span className="dg-slot-number">{step.index + 1}</span>{slot ? <>
        <HeroDisplay heroId={slot.heroId} heroName={names.get(slot.heroId)} iconSize={step.type === 'pick' ? 26 : 22} showName={false} link={false} />
        <span className="dg-slot-label"><strong>{names.get(slot.heroId)}</strong>{step.type === 'pick' && player && <small>{player}</small>}</span>
      </> : <span className="dg-slot-empty">{type}</span>}
    </button>;
  };
  return <div className="dg-board-view">
    <section className="dg-card dg-board" aria-label="Practice draft">
      <header className="dg-board-header">
        <div className="dg-board-status" role="status" aria-live="polite">
          <strong className={`dg-phase-badge dg-phase-${action ? action.type : 'done'}`}><span />{action ? `${editing !== null ? 'Editing · ' : ''}${action.side === 'our' ? 'Our' : 'Their'} ${action.type}` : 'Draft complete'}</strong>
          <small>{action ? `${activeIndex + 1} / ${model.sequence.length}` : `${board.length} actions`}</small>
          {!model.valid && <small className="dg-warning">These picks can't all go to different players in their positions.</small>}
        </div>
        <div className="dg-board-tools">
          <button type="button" className="dg-icon-button" aria-label="Undo" title="Undo" disabled={!state.undo?.length || !editable} onClick={() => { reset(); onTravel('undo'); }}><Undo2 size={16} /></button>
          <button type="button" className="dg-icon-button" aria-label="Redo" title="Redo" disabled={!state.redo?.length || !editable} onClick={() => { reset(); onTravel('redo'); }}><Redo2 size={16} /></button>
          <button type="button" className="dg-icon-button" aria-label="Clear board" title="Clear board" disabled={!board.length || !editable}
            onClick={() => { if (window.confirm('Clear this board? You can undo this.')) { reset(); onBoard([]); } }}><RotateCcw size={15} /></button>
        </div>
      </header>
      <progress className="dg-board-progress" max={model.sequence.length} value={board.length} aria-label="Draft progress" />
      <div className="dg-order" aria-label="Picks and bans in draft order">
        <div className="dg-order-row dg-order-teams">{SIDES.map(side => <header key={side} className={`dg-order-team dg-order-${side}${action?.side === side ? ' dg-order-active' : ''}`}>
          <span>{side === 'our' ? 'Us' : 'Them'} · {(side === 'our') === config.firstPick ? 'first pick' : 'second pick'}</span><h3>{teamOf(data, config, side).name}</h3>
        </header>)}</div>
        {phases.map((phase, index) => <Fragment key={index}>
          <div className={`dg-order-phase dg-order-phase-${phase.type}`}>{phase.label}</div>
          {phase.rows.map((row, rowIndex) => <div className="dg-order-row" key={rowIndex}>{row.map(step => <Fragment key={step.index}>{cell(step)}</Fragment>)}</div>)}
        </Fragment>)}
      </div>
    </section>
    <WhoIsLeft picks={picks} used={used} action={action} />
  </div>;
}
