import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CopyPlus, RefreshCw } from 'lucide-react';
import { draftTargetSection, placeDraftTarget } from '../../../../shared/draftPlan.js';
import { gameDraftPhase } from '../../../../shared/draftGame.js';
import HeroMenu from './HeroMenu';
import HeroPanel from './HeroPanel';
import PlanRail from './PlanRail';
import ScoutReport from './ScoutReport';
import PracticeDraft from './PracticeDraft';
import LiveGame from './LiveGame';
import OwnerTools from './OwnerTools';
import Presence from './Presence';
import { WorkspaceContext, DRAG_TYPE } from './workspace';
import { leagueScope, teamOf } from './scouting';
import { stamp } from './api';

const days = iso => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86400000));

// One open match plan: scouting for each roster, the practice board and the live game on the left,
// the plan always on the right. Every hero opens the same menu and can be dragged into the plan.
export default function DraftWorkspace({ doc, data, model, canEdit, canManage, busy, saveStatus, report, initialTab = 'opponent', presence = [], live = false, lastChange = null, selfId = null,
  onTab, onRename, onPlan, onBoard, onTravel, onClone, onHome, onReopen, onRetrySave, onRefresh, onRefreshContext, onProfileSaved }) {
  const config = doc.state.config, plan = doc.state.plan;
  const [tab, setTab] = useState(initialTab), [menu, setMenu] = useState(null), [panelHero, setPanelHero] = useState(null), [liveState, setLiveState] = useState(null);
  const dragged = useRef(false), quick = useRef(null), removeRef = useRef(null);
  const [planDrag, setPlanDrag] = useState(null);
  const editable = canEdit && !busy;
  useEffect(() => { onTab?.(tab); }, [tab, onTab]);
  const names = useMemo(() => new Map(data.heroes.map(h => [h.id, h.name])), [data.heroes]);
  const portraits = useMemo(() => new Map(data.heroes.map(h => [h.id, h.portraitUrl])), [data.heroes]);
  const plannedIds = useMemo(() => new Set(plan.targets.map(t => t.heroId)), [plan.targets]);
  const place = useCallback((heroId, section, playerId = null, beforeHeroId) => {
    if (editable) onPlan(placeDraftTarget(plan, config, heroId, section, { playerId, beforeHeroId }));
  }, [editable, onPlan, plan, config]);
  const openMenu = useCallback((anchor, heroId, playerId = null) => {
    if (dragged.current) return;
    setMenu(old => old?.heroId === heroId && old.anchor === anchor ? null : { anchor, heroId, playerId });
  }, []);
  // Removing a planned hero by dragging it out: the newest plan, for a drop that ends a drag.
  useEffect(() => { removeRef.current = heroId => onPlan({ ...plan, targets: plan.targets.filter(t => t.heroId !== heroId) }); }, [onPlan, plan]);
  const dragProps = useCallback((heroId, playerId = null, fromPlan = false) => ({
    draggable: editable,
    onDragStart: event => {
      if (!editable) { event.preventDefault(); return; }
      event.dataTransfer.clearData(); event.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ heroId, playerId }));
      event.dataTransfer.effectAllowed = 'copyMove'; dragged.current = true; setMenu(null);
      // After the drag has started: changing the page inside dragstart can cancel the drag.
      if (fromPlan) setTimeout(() => setPlanDrag(heroId), 0);
    },
    onDragEnd: event => {
      setTimeout(() => { dragged.current = false; }, 0);
      if (!fromPlan) return;
      setPlanDrag(null);
      // Dragged out of the browser window. Escape inside the window cancels instead.
      const { clientX: x, clientY: y } = event;
      if (event.dataTransfer.dropEffect === 'none' && (x <= 0 || y <= 0 || x >= window.innerWidth || y >= window.innerHeight)) removeRef.current?.(heroId);
    },
  }), [editable]);
  // While a planned hero is dragged, anywhere outside the plan is a drop target that removes it.
  useEffect(() => {
    if (planDrag === null) return undefined;
    const outside = event => !(event.target instanceof Element && event.target.closest('.dg-rail'));
    const over = event => { if (outside(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } };
    const drop = event => { if (outside(event)) { event.preventDefault(); removeRef.current?.(planDrag); } };
    document.addEventListener('dragover', over); document.addEventListener('drop', drop);
    return () => { document.removeEventListener('dragover', over); document.removeEventListener('drop', drop); };
  }, [planDrag]);
  const dropHero = useCallback((event, section, beforeHeroId) => {
    if (!editable || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
    event.preventDefault(); event.stopPropagation();
    try { const row = JSON.parse(event.dataTransfer.getData(DRAG_TYPE)); if (names.has(row.heroId)) place(row.heroId, section, row.playerId, beforeHeroId); }
    catch { /* Ignore unrelated or malformed drag payloads. */ }
  }, [editable, names, place]);
  const setQuickAction = useCallback(value => { quick.current = value; }, []);
  const context = useMemo(() => ({ data, config, names, portraits, plan, setPlan: onPlan, canEdit, busy, openMenu, dragProps, dropHero, plannedIds, menuHeroId: menu?.heroId ?? null, planDrag }),
    [data, config, names, portraits, plan, onPlan, canEdit, busy, openMenu, dragProps, dropHero, plannedIds, menu, planDrag]);

  // What the plan rail dims, and which plan section is up, on the practice board and in a live game.
  const practice = useMemo(() => {
    const rows = doc.state.board.map((entry, i) => ({ heroId: entry.heroId, ...model.sequence[i] }));
    const phase = gameDraftPhase(rows.map(r => ({ side: r.side, type: r.type })), config);
    return { taken: new Map(rows.map(r => [r.heroId, { side: r.side, type: r.type }])), currentSection: phase?.action && phase.phase ? `${phase.action.type}-${phase.phase}` : null };
  }, [doc.state.board, model.sequence, config]);
  const rail = tab === 'practice' ? practice : tab === 'live' ? liveState : null;

  const menuTarget = menu && plan.targets.find(t => t.heroId === menu.heroId);
  const built = menu && tab === 'practice' ? quick.current?.build(menu.heroId, menu.playerId) : null;
  const closeMenu = useCallback(() => setMenu(null), []);
  const closePanel = useCallback(() => setPanelHero(null), []);
  const us = teamOf(data, config, 'our'), them = teamOf(data, config, 'opponent'), patch = data.meta.current;
  const tabs = [['opponent', them.name], ['our', us.name], ['practice', 'Practice draft'], ['live', 'Live game'], ...(canManage ? [['owner', 'Owner tools']] : [])];

  return <WorkspaceContext.Provider value={context}>
    <div className="dg-workspace">
      <header className="dg-topbar">
        <button type="button" className="dg-back" onClick={onHome} title="All plans"><ArrowLeft size={16} />Plans</button>
        <input className="dg-plan-name" aria-label="Plan name" maxLength={100} value={doc.name} disabled={!canEdit} onChange={e => onRename(e.target.value)} />
        <span className={`dg-save-status${saveStatus === 'Save failed' ? ' dg-warning' : ''}`} role="status">{saveStatus}</span>
        <Presence people={presence} live={live} selfId={selfId} lastChange={lastChange} />
        {saveStatus === 'Save failed' && <button type="button" onClick={onRetrySave}>Retry save</button>}
        {canEdit ? <button type="button" disabled={busy} onClick={onClone} title="Copy this plan to try another approach"><CopyPlus size={14} />Save alternative</button>
          : <button type="button" disabled={busy} onClick={onReopen}><RefreshCw size={14} />Refresh plan</button>}
      </header>
      <section className="dg-matchbar" aria-label="Matchup">
        <h1><span>{us.name}</span><small>vs</small><span>{them.name}</span></h1>
        <dl>
          <div><dt>Season</dt><dd>{data.season.name}</dd></div>
          <div><dt>Order</dt><dd>{config.firstPick ? 'We pick first' : 'We pick second'}</dd></div>
          {patch && <div><dt>Patch</dt><dd>{patch.key} · {days(patch.startsAt)} days old</dd></div>}
          {data.league && <div><dt>League meta</dt><dd>{leagueScope(data.league)}</dd></div>}
          <div><dt>Scouting</dt><dd>{stamp(data.analytics?.generatedAt || data.generatedAt)}{data.analytics?.stale ? ' · refresh overdue' : ''}</dd></div>
        </dl>
        <button type="button" disabled={!editable} onClick={onRefresh} title="Rebuild scouting with games up to now"><RefreshCw size={14} />Refresh scouting</button>
      </section>
      <nav className="dg-tabs" aria-label="Draft Lab views">{tabs.map(([key, label]) => <button key={key} type="button" aria-pressed={tab === key}
        className="dg-tab" onClick={() => { setTab(key); setMenu(null); }}>{key === 'opponent' && <small>Opponent</small>}{key === 'our' && <small>Us</small>}{label}</button>)}</nav>
      <div className="dg-layout">
        <div className="dg-main">
          {(tab === 'opponent' || tab === 'our') && <ScoutReport key={tab} side={tab} focusHero={panelHero} />}
          {tab === 'practice' && <PracticeDraft state={doc.state} model={model} onBoard={onBoard} onTravel={onTravel} setQuickAction={setQuickAction} />}
          {tab === 'live' && <LiveGame onDraftState={setLiveState} />}
          {tab === 'owner' && canManage && <OwnerTools data={data} config={config} busy={busy} report={report} onProfileSaved={onProfileSaved} onRefresh={onRefreshContext} />}
        </div>
        <PlanRail plan={plan} onChange={onPlan} taken={rail?.taken} currentSection={rail?.currentSection} report={report} />
      </div>
      {menu && <HeroMenu heroId={menu.heroId} heroName={names.get(menu.heroId) || `Hero ${menu.heroId}`} anchor={menu.anchor} canEdit={editable}
        currentSection={menuTarget ? draftTargetSection(menuTarget) : null}
        quickAction={built && { label: built.label, run: () => { built.run(); closeMenu(); } }}
        onDetails={() => { setPanelHero(menu.heroId); closeMenu(); }}
        onChoose={section => { place(menu.heroId, section, menu.playerId ?? menuTarget?.playerId ?? null); closeMenu(); }}
        onRemove={() => { onPlan({ ...plan, targets: plan.targets.filter(t => t.heroId !== menu.heroId) }); closeMenu(); }}
        onClose={closeMenu} />}
      {panelHero && <HeroPanel key={panelHero} heroId={panelHero} onClose={closePanel} onPlan={(heroId, section) => place(heroId, section)} />}
    </div>
  </WorkspaceContext.Provider>;
}
