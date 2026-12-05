import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { analyzeDraft, DEFAULT_FORMAT, MODEL_VERSION, validateDraftState, validateFormat } from '../../../shared/draftModel.js';
import { emptyDraftPlan, applyDraftPlan } from '../../../shared/draftPlan.js';
import { applyDraftOps, diffDraft } from '../../../shared/draftSync.js';
import PlansHome from './draftgod/PlansHome';
import DraftWorkspace from './draftgod/DraftWorkspace';
import { request } from './draftgod/api';
import './draftgod/draftgod.css';

const signature = doc => JSON.stringify([doc.name, doc.state]);
// The last version this browser has from the server; local edits are pushed as a diff against it.
const snapshot = doc => ({ id: doc.id, revision: doc.revision, name: doc.name, state: doc.state, signature: signature(doc) });
const newClientId = () => globalThis.crypto?.randomUUID?.() || `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const initialConfig = setup => ({ seasonId: setup.seasonId, ourTeam: setup.ourTeam, opponentTeam: setup.opponentTeam,
  firstPick: true, radiant: true, asOf: new Date().toISOString(), format: DEFAULT_FORMAT,
  lineups: Object.fromEntries(['our', 'opponent'].map(side => {
    const team = setup.teams.find(t => t.key === (side === 'our' ? setup.ourTeam : setup.opponentTeam));
    return [side, (team?.roster.players || []).slice(0, 5).map((p, index) => ({ id: p.id, role: index + 1 }))];
  })) });

export default function DraftGodPage() {
  const { user, loading: authLoading } = useAuth();
  const allowed = Boolean(user?.canDraftGod), localKey = `draftgod:last-open:${user?.accountId}`;
  const [setup, setSetup] = useState(null), [config, setConfig] = useState(null), [doc, setDoc] = useState(null), [data, setData] = useState(null);
  const [view, setView] = useState('home'), [entryTab, setEntryTab] = useState('opponent'), [drafts, setDrafts] = useState([]);
  const [workspaces, setWorkspaces] = useState([]), [workspaceId, setWorkspaceId] = useState(0), [canManage, setCanManage] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [saveStatus, setSaveStatus] = useState(''), [tick, setTick] = useState(0);
  const [presence, setPresence] = useState([]), [live, setLive] = useState(false), [lastChange, setLastChange] = useState(null), [clientId] = useState(newClientId);
  const currentTab = useRef('opponent'), listRef = useRef(null), synced = useRef(null), inFlight = useRef(false), latest = useRef(null), generation = useRef(0);
  latest.current = doc;
  const activeWorkspace = workspaces.find(w => w.id === workspaceId);
  const canEdit = doc ? doc.canEdit !== false : canManage || Boolean(activeWorkspace?.canEdit);
  const refreshList = useCallback(async (scope = workspaceId) => setDrafts((await request(`/drafts?workspaceId=${scope}`)).drafts), [workspaceId]);
  listRef.current = refreshList;
  const install = useCallback(async (document, token, signal, tab = 'opponent') => {
    const scope = document.workspaceId || 0;
    const [catalog, context] = await Promise.all([request(`?seasonId=${document.state.config.seasonId}${scope ? `&workspaceId=${scope}` : ''}`),
      request('/context', { method: 'POST', body: JSON.stringify({ config: document.state.config, workspaceId: scope || null }) })]);
    if (token !== generation.current || signal?.aborted) return;
    synced.current = snapshot(document); setLastChange(null);
    setSetup(catalog); setData(context); setConfig(document.state.config); setDoc(document); setWorkspaceId(scope);
    setSaveStatus(document.canEdit === false ? 'View only' : 'Saved'); setEntryTab(tab); setView('plan');
    try { localStorage.setItem(localKey, String(document.id)); } catch { /* Optional browser preference. */ }
    setDrafts((await request(`/drafts?workspaceId=${scope}`)).drafts);
  }, [localKey]);
  useEffect(() => {
    if (!allowed) return undefined;
    const controller = new AbortController(), token = ++generation.current; setBusy(true);
    (async () => {
      const scopes = await request('/workspaces', { signal: controller.signal });
      if (controller.signal.aborted) return;
      setWorkspaces(scopes.workspaces); setCanManage(scopes.canManage);
      const scope = scopes.workspaces[0]?.id || 0; setWorkspaceId(scope);
      const catalog = await request(scope ? `?workspaceId=${scope}` : '', { signal: controller.signal });
      if (controller.signal.aborted) return;
      setSetup(catalog); if (catalog.seasonId) setConfig(initialConfig(catalog));
      const plans = (await request(`/drafts?workspaceId=${scope}`)).drafts; setDrafts(plans);
      let last; try { last = Number(localStorage.getItem(localKey)); } catch { /* Optional preference. */ }
      last ||= plans[0]?.id;
      if (last) {
        try { await install(await request(`/drafts/${last}`, { signal: controller.signal }), token, controller.signal); }
        catch (e) { if (![403, 404].includes(e.status)) throw e; }
      }
    })().catch(e => { if (!controller.signal.aborted) setError(e.message); }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [allowed, install, localKey]);
  // A newer server version (a teammate's change, or our own save) with any local edits not yet on
  // the server replayed on top. `since` is the version those local edits were made against.
  const acceptServer = useCallback((server, since = synced.current) => {
    const current = latest.current;
    if (!current || current.id !== server.id) return;
    const pending = since ? diffDraft(since, current) : null;
    synced.current = snapshot(server);
    const next = pending ? applyDraftOps(server, pending) : server;
    setDoc(c => c?.id === server.id ? { ...c, name: next.name, state: next.state, revision: server.revision, updatedAt: server.updatedAt } : c);
  }, []);
  const reload = useCallback(async (id, message) => {
    const fresh = await request(`/drafts/${id}`);
    if (latest.current?.id !== id) return;
    synced.current = snapshot(fresh); setDoc(fresh); setSaveStatus('Saved'); if (message) setError(message);
  }, []);
  // Push local edits shortly after the last one. The server applies them to its current version, so
  // teammates editing other parts of the plan at the same time never overwrite each other.
  useEffect(() => {
    if (!allowed || !doc || doc.canEdit === false || !synced.current || synced.current.id !== doc.id || signature(doc) === synced.current.signature) return undefined;
    setSaveStatus('Unsaved changes');
    const timer = setTimeout(async () => {
      const base = synced.current, sent = latest.current;
      if (inFlight.current || !base || !sent || base.id !== sent.id) return;
      const ops = diffDraft(base, sent);
      if (!ops) { synced.current = { ...base, signature: signature(sent) }; setSaveStatus('Saved'); return; }
      inFlight.current = true; setSaveStatus('Saving…');
      try {
        const updated = await request(`/drafts/${sent.id}/changes`, { method: 'POST', body: JSON.stringify({ ops, clientId }) });
        // A teammate's newer version may already have arrived, with this change in it.
        if (latest.current?.id === sent.id && updated.revision > synced.current.revision) acceptServer(updated, sent);
        if (latest.current?.id === sent.id) setSaveStatus('Saved');
      } catch (e) {
        if (latest.current?.id !== sent.id) return;
        setSaveStatus('Save failed');
        // The change no longer fits the plan as teammates left it: take their version.
        if (e.status === 400 || e.status === 409) await reload(sent.id, `${e.message} Your last change was undone; the plan now shows your team’s latest version.`).catch(() => setError(e.message));
        else setError(e.message);
      } finally { inFlight.current = false; setTick(n => n + 1); }
    }, 400);
    return () => clearTimeout(timer);
  }, [allowed, doc, tick, clientId, acceptServer, reload]);
  // Live room for the open plan: teammates' changes and who is here.
  const docId = doc?.id, docWorkspace = doc?.workspaceId;
  useEffect(() => {
    if (!allowed || !docId) return undefined;
    let source = null, retry = null, delay = 1000, stopped = false;
    const connect = () => {
      source = new EventSource(`/api/draft-lab/drafts/${docId}/stream?clientId=${encodeURIComponent(clientId)}`);
      source.addEventListener('open', () => {
        delay = 1000; setLive(true);
        request(`/drafts/${docId}/activity`, { method: 'POST', body: JSON.stringify({ clientId, tab: currentTab.current }) }).catch(() => {});
      });
      source.addEventListener('presence', event => setPresence(JSON.parse(event.data).people || []));
      source.addEventListener('change', event => {
        const server = JSON.parse(event.data);
        if (server.clientId === clientId || !synced.current || synced.current.id !== server.id || server.revision <= synced.current.revision) return;
        const configChanged = JSON.stringify(server.state.config) !== JSON.stringify(synced.current.state.config);
        acceptServer(server);
        if (server.by) setLastChange({ name: server.by.name, revision: server.revision });
        // New lineups or data cutoff: rebuild the scouting for everyone.
        if (configChanged) request('/context', { method: 'POST', body: JSON.stringify({ config: server.state.config, workspaceId: docWorkspace || null }) })
          .then(context => { if (latest.current?.id === server.id) setData(context); }).catch(e => setError(e.message));
      });
      source.addEventListener('deleted', event => {
        const by = JSON.parse(event.data).by; stopped = true; source.close();
        if (latest.current?.id !== docId) return;
        synced.current = null; setDoc(null); setData(null); setView('home'); setError(`${by?.name || 'A teammate'} deleted this plan.`);
        listRef.current?.().catch(() => {});
      });
      source.addEventListener('closed', () => { stopped = true; source.close(); setLive(false); setPresence([]); setError('You no longer have access to this plan.'); });
      source.onerror = () => {
        setLive(false);
        if (!stopped && source.readyState === EventSource.CLOSED) { retry = setTimeout(connect, delay); delay = Math.min(delay * 2, 30000); }
      };
    };
    connect();
    return () => { stopped = true; clearTimeout(retry); source?.close(); setLive(false); setPresence([]); };
  }, [allowed, docId, docWorkspace, clientId, acceptServer]);
  const reportTab = useCallback(tab => {
    currentTab.current = tab;
    if (!latest.current) return;
    request(`/drafts/${latest.current.id}/activity`, { method: 'POST', body: JSON.stringify({ clientId, tab }) }).catch(() => {});
  }, [clientId]);
  useEffect(() => {
    if (!doc || signature(doc) === synced.current?.signature) return undefined;
    const warn = e => { e.preventDefault(); e.returnValue = ''; }; window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [doc]);
  useEffect(() => { if (view === 'home' && docId) reportTab('home'); }, [view, docId, reportTab]);
  useEffect(() => {
    if (!lastChange) return undefined;
    const timer = setTimeout(() => setLastChange(null), 8000); return () => clearTimeout(timer);
  }, [lastChange]);
  const liveConfig = doc?.state.config, liveBoard = doc?.state.board, poolNotes = doc?.state.plan?.pools;
  const plannedData = useMemo(() => data && liveConfig ? applyDraftPlan(data, liveConfig, poolNotes ? { pools: poolNotes } : undefined) : data, [data, liveConfig, poolNotes]);
  const model = useMemo(() => plannedData && liveConfig ? analyzeDraft(plannedData, liveConfig, liveBoard) : null, [plannedData, liveConfig, liveBoard]);
  const canLeave = () => !inFlight.current && (!doc || signature(doc) === synced.current?.signature || window.confirm('This plan has unsaved changes. Continue without saving them?'));

  async function selectWorkspace(scope) {
    if (!canLeave()) return; setBusy(true); setError(''); ++generation.current;
    try { const catalog = await request(scope ? `?workspaceId=${scope}` : ''); setWorkspaceId(scope); setSetup(catalog); setConfig(initialConfig(catalog)); setDoc(null); setData(null); synced.current = null; await refreshList(scope); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function refreshContext(nextConfig) {
    if (!canEdit) return;
    setBusy(true);
    try { const context = await request('/context', { method: 'POST', body: JSON.stringify({ config: nextConfig, workspaceId: doc.workspaceId }) }); setData(context); setDoc(current => ({ ...current, state: { ...current.state, config: nextConfig, modelVersion: MODEL_VERSION } })); }
    finally { setBusy(false); }
  }
  async function chooseSeason(id) {
    setBusy(true); setError('');
    try { const catalog = await request(`?seasonId=${id}`); setSetup(catalog); setConfig(initialConfig(catalog)); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  function chooseTeam(side, key) {
    const team = setup.teams.find(t => t.key === key);
    setConfig(current => ({ ...current, [side === 'our' ? 'ourTeam' : 'opponentTeam']: key, lineups: { ...current.lineups, [side]: (team?.roster.players || []).slice(0, 5).map((p, index) => ({ id: p.id, role: index + 1 })) } }));
  }
  async function startDraft(formatText) {
    if (!canLeave()) return; setBusy(true); setError(''); const token = ++generation.current;
    try {
      const scope = workspaceId;
      // No workspace selected: only the owner gets here, and the plan stays in their private archive.
      const format = { id: formatText.trim() === DEFAULT_FORMAT.actions.join(' ') ? DEFAULT_FORMAT.id : 'custom-v1', name: 'League draft', actions: formatText.trim().toUpperCase().split(/\s+/) };
      validateFormat(format); const state = { version: 1, modelVersion: MODEL_VERSION, config: { ...config, format }, plan: emptyDraftPlan(), board: [], undo: [], redo: [] }; validateDraftState(state);
      const context = await request('/context', { method: 'POST', body: JSON.stringify({ config: state.config, workspaceId: scope }) });
      const name = `${context.teams[config.ourTeam].name} vs ${context.teams[config.opponentTeam].name}`.slice(0, 100);
      const created = await request('/drafts', { method: 'POST', body: JSON.stringify({ name, state, workspaceId: scope, inheritPools: true }) }); if (generation.current !== token) return;
      synced.current = snapshot(created); setLastChange(null);
      setWorkspaceId(scope); setData(context); setDoc(created); setSaveStatus('Saved'); setEntryTab('opponent'); setView('plan');
      try { localStorage.setItem(localKey, String(created.id)); } catch { /* Optional browser preference. */ }
      await refreshList(scope);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function openDraft(id, tab) {
    if (doc?.id === id && view === 'home' && !tab) { setView('plan'); return; }
    if (!canLeave()) return; setBusy(true); setError(''); const token = ++generation.current;
    try { await install(await request(`/drafts/${id}`), token, null, tab); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function deleteDraft(d) {
    try { await request(`/drafts/${d.id}`, { method: 'DELETE' }); if (doc?.id === d.id) { setDoc(null); setData(null); synced.current = null; } await refreshList(); }
    catch (e) { setError(e.message); }
  }
  async function cloneDraft() {
    if (!doc || !canEdit) return; setBusy(true); setError(''); const token = ++generation.current;
    try { const copy = await request('/drafts', { method: 'POST', body: JSON.stringify({ workspaceId: doc.workspaceId, name: `${doc.name.slice(0, 85)} · alternative`, state: doc.state }) }); await install(copy, token, null, 'practice'); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  const changePlan = useCallback(nextPlan => {
    if (!canEdit || !latest.current) return;
    try { validateDraftState({ ...latest.current.state, plan: nextPlan }); } catch (e) { setError(e.message); return; }
    setDoc(current => ({ ...current, state: { ...current.state, plan: nextPlan } }));
  }, [canEdit]);
  // Returns whether the board changed, so the board can keep the half-made choice on failure.
  function changeBoard(board) {
    if (!canEdit) return false;
    try {
      const next = { ...doc.state, board, undo: [...(doc.state.undo || []), doc.state.board].slice(-40), redo: [] }; validateDraftState(next);
      if (!analyzeDraft(plannedData, next.config, next.board).valid) throw new Error('These picks can’t all go to different players in their positions. Choose the player for the pick, or confirm the hero in that player’s pool notes.');
      setDoc(current => ({ ...current, state: next })); setError(''); return true;
    } catch (e) { setError(e.message); return false; }
  }
  function travel(direction) {
    if (!canEdit) return; const stack = doc.state[direction] || []; if (!stack.length) return; const other = direction === 'undo' ? 'redo' : 'undo';
    setDoc(current => ({ ...current, state: { ...current.state, board: stack.at(-1), [direction]: stack.slice(0, -1), [other]: [...(current.state[other] || []), current.state.board].slice(-40) } }));
  }

  if (authLoading) return <p>Loading…</p>;
  if (!allowed) return <Navigate to="/" replace />;
  const open = view === 'plan' && doc && plannedData && model;
  return <div className={`ui-page dg-page${open ? ' dg-page-plan' : ''}`}>
    {!open && <header className="dg-page-header"><div><h1>Draft Lab</h1><p className="dg-muted">{activeWorkspace ? `${activeWorkspace.name} · shared with the team roster` : 'Private archive'}</p></div></header>}
    {error && <div className="dg-error" role="alert"><span>{error}</span><button type="button" onClick={() => setError('')}>Dismiss</button></div>}
    {busy && <p className="dg-loading" role="status">Loading…</p>}
    {open ? <DraftWorkspace key={doc.id} doc={doc} data={plannedData} model={model} canEdit={canEdit} canManage={canManage} busy={busy}
      saveStatus={saveStatus} report={setError} initialTab={entryTab} presence={presence} live={live} lastChange={lastChange} selfId={user?.accountId ? Number(user.accountId) : null} onTab={reportTab}
      onRename={name => setDoc(current => ({ ...current, name }))} onPlan={changePlan} onBoard={changeBoard} onTravel={travel} onClone={cloneDraft}
      onHome={() => setView('home')} onReopen={() => openDraft(doc.id, 'opponent')} onRetrySave={() => setTick(n => n + 1)}
      onRefresh={() => refreshContext({ ...doc.state.config, asOf: new Date().toISOString() }).catch(e => setError(e.message))}
      onRefreshContext={refreshContext} onProfileSaved={(id, profile) => setData(current => ({ ...current, heroProfiles: { ...current.heroProfiles, [id]: profile } }))} />
      : <PlansHome setup={setup} config={config} setConfig={setConfig} workspaces={workspaces} workspaceId={workspaceId} canManage={canManage} canEdit={canManage || Boolean(activeWorkspace?.canEdit)}
        drafts={drafts} doc={doc && data ? doc : null} busy={busy} report={setError} onWorkspace={selectWorkspace} onSeason={chooseSeason} onTeam={chooseTeam} onStart={startDraft}
        onOpen={id => openDraft(id)} onDelete={deleteDraft} onRefreshList={() => refreshList().catch(e => setError(e.message))} onBack={() => setView('plan')} />}
  </div>;
}
