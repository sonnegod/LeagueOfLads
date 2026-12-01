import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import Select from 'react-select';
import AsyncSelect from 'react-select/async';
import { useAuth } from '../context/AuthContext';
import HeroDisplay from '../components/HeroDisplay';
import { analyzeDraft, DEFAULT_FORMAT, MODEL_VERSION, TRAITS, validateDraftState, validateFormat } from '../../../shared/draftModel.js';
import DraftIntelligence from './DraftIntelligence';
import DraftLive from './DraftLive';
import DraftGame from './DraftGame';
import DraftPrep from './DraftPrep';
import DraftWorkspaceAccess from './DraftWorkspaceAccess';
import { emptyDraftPlan, applyDraftPlan } from '../../../shared/draftPlan.js';
import './DraftGod.css';

const styles = {
  control: b => ({ ...b, background: '#0f172a', borderColor: '#334155', minWidth: 0 }),
  menu: b => ({ ...b, background: '#111827', zIndex: 30 }),
  option: (b, s) => ({ ...b, background: s.isFocused ? '#1e3a5f' : '#111827', color: '#e2e8f0' }),
  singleValue: b => ({ ...b, color: '#e2e8f0' }), input: b => ({ ...b, color: '#e2e8f0' }),
};
const option = row => ({ value: row.id, label: `${row.name} (${row.id})` });
const signature = doc => JSON.stringify([doc.name, doc.state]);
const winRate = row => row?.games ? `${(100 * row.wins / row.games).toFixed(1)}%` : 'No sample';
const stamp = iso => iso ? new Date(iso).toLocaleString() : 'Unknown';
const localTime = iso => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
async function request(path, options = {}) {
  const response = await fetch(`/api/draftgod${path}`, { ...options, cache: 'no-store', credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...options.headers } });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Draft God request failed'), { status: response.status });
  return data;
}
const initialConfig = setup => ({ seasonId: setup.seasonId, ourTeam: setup.ourTeam, opponentTeam: setup.opponentTeam,
  firstPick: true, radiant: true, asOf: new Date().toISOString(), format: DEFAULT_FORMAT,
  lineups: Object.fromEntries(['our', 'opponent'].map(side => {
    const team = setup.teams.find(t => t.key === (side === 'our' ? setup.ourTeam : setup.opponentTeam));
    return [side, (team?.roster.players || []).slice(0, 5).map((p, index) => ({ id: p.id, role: index + 1 }))];
  })) });

function LineupEditor({ side, config, setup, onChange, disabled, knownPlayers }) {
  const team = setup.teams.find(t => t.key === config[side === 'our' ? 'ourTeam' : 'opponentTeam']);
  const lineup = config.lineups[side], roster = team?.roster.players || [];
  const [extra, setExtra] = useState([]);
  const candidates = [...new Map([...roster, ...extra, ...knownPlayers.filter(p => lineup.some(l => l.id === p.id))].map(p => [p.id, p])).values()];
  const setLineup = next => onChange({ ...config, lineups: { ...config.lineups, [side]: next } });
  const nextRole = [1, 2, 3, 4, 5].find(role => !lineup.some(player => player.role === role)) || 0;
  const search = async query => query.trim().length < 2 ? [] : (await request(`/players?search=${encodeURIComponent(query)}`)).players.map(option);
  return <section className="dg-panel dg-lineup"><h3>{side === 'our' ? 'Your lineup' : 'Opponent lineup'} <span>{lineup.length}/5</span></h3>
    <p className="dg-muted">{team?.roster.source === 'signup' ? 'Signup roster: confirm who is playing today.' : 'Historical appearances: confirm the actual players and stand-ins.'} Positions default to player order; adjust them as needed.</p>
    <div className="dg-lineup-rows">{lineup.map((player, index) => {
      const name = candidates.find(p => p.id === player.id)?.name || `Player ${player.id}`;
      return <div key={player.id} className="dg-lineup-row"><span><strong>{name}</strong><small>{player.id}</small></span>
        <label><span className="sr-only">Position for {name}</span><select value={player.role} disabled={disabled}
          onChange={e => setLineup(lineup.map((p, i) => i === index ? { ...p, role: Number(e.target.value) } : p))}>
          <option value={0}>Position unknown</option>{[1, 2, 3, 4, 5].map(role => <option key={role} value={role}>Position {role}</option>)}</select></label>
        <button type="button" disabled={disabled} aria-label={`Remove ${name} from ${side} lineup`} onClick={() => setLineup(lineup.filter(p => p.id !== player.id))}>Remove</button></div>;
    })}</div>
    {lineup.length < 5 && <><label>Add team member<select disabled={disabled} value="" onChange={e => {
      if (e.target.value) setLineup([...lineup, { id: Number(e.target.value), role: nextRole }]);
    }}><option value="">Choose a player</option>{candidates.filter(p => !lineup.some(l => l.id === p.id)).map(p =>
      <option key={p.id} value={p.id}>{p.name} ({p.id})</option>)}</select></label>
      <label htmlFor={`dg-standin-${side}`}>Find a stand-in by name or account ID</label>
      <AsyncSelect inputId={`dg-standin-${side}`} styles={styles} loadOptions={search} cacheOptions
        placeholder="Type at least two characters…" noOptionsMessage={() => 'Search players in PlayerInfo'} isDisabled={disabled} value={null}
        onChange={v => { if (!v || lineup.some(p => p.id === v.value)) return;
          setExtra(current => [...current, { id: v.value, name: v.label.replace(/ \(\d+\)$/, '') }]); setLineup([...lineup, { id: v.value, role: nextRole }]); }} />
    </>}
  </section>;
}

function Scouting({ data, config, onProfileSaved, report, canManageProfiles }) {
  const [side, setSide] = useState('opponent'), [heroId, setHeroId] = useState(data.heroes[0]?.id);
  const profile = data.heroProfiles[heroId];
  const [roles, setRoles] = useState(profile?.roles || []), [tags, setTags] = useState(profile?.tags || []), [busy, setBusy] = useState(false);
  useEffect(() => { setRoles(profile?.roles || []); setTags(profile?.tags || []); }, [profile, heroId]);
  const names = new Map(data.heroes.map(h => [h.id, h.name]));
  const team = data.teams[side === 'our' ? config.ourTeam : config.opponentTeam];
  const toggle = (list, value) => list.includes(value) ? list.filter(v => v !== value) : [...list, value];
  async function saveProfile(e) {
    e.preventDefault(); setBusy(true);
    try { const result = await request(`/heroes/${heroId}`, { method: 'PUT', body: JSON.stringify({ roles, tags, patch: data.meta.current?.key }) }); onProfileSaved(heroId, result.profile); }
    catch (e) { report(e.message); } finally { setBusy(false); }
  }
  return <div className="dg-scouting"><div className="ui-tabs"><button className="ui-tab" aria-pressed={side === 'our'} onClick={() => setSide('our')}>Your team</button>
    <button className="ui-tab" aria-pressed={side === 'opponent'} onClick={() => setSide('opponent')}>Opponent</button></div>
    <div className="dg-two-columns"><section className="dg-panel"><h2>Confirmed player pools</h2>{config.lineups[side].map(({ id, role }) => {
      const player = data.players[id];
      return <details key={id} className="dg-player-detail"><summary><strong>{player.name}</strong><span>{role ? `Pos ${role} · ` : ''}{player.games} league games · {winRate(player)}</span></summary>
        <div className="dg-table-wrap"><table><thead><tr><th>Hero</th><th>Games</th><th>W–L</th><th>Win rate</th><th>Retained outcomes</th><th>Current patch</th></tr></thead><tbody>{player.heroes.map(hero =>
          <tr key={hero.id}><td><HeroDisplay heroId={hero.id} heroName={names.get(hero.id)} iconSize={24} /></td><td title={Object.entries(hero.patches || {}).map(([key,r])=>`${key}: ${r.wins}W/${r.games-r.wins}L`).join("; ")}>{hero.games}</td><td>{hero.wins}–{hero.games - hero.wins}</td><td>{winRate(hero)}</td><td>{hero.effectiveGames?.toFixed(1)}</td><td>{hero.currentGames}</td></tr>)}</tbody></table></div>
        {!player.games && <p>No eligible league history before the cutoff.</p>}<h4>Public practice · previous {data.coverage.public.lookbackDays??180} days</h4>
        <p className="dg-muted">{player.publicFresh ? 'Usable observations at this cutoff.' : 'Stale or unverified collection; results excluded from performance scoring. Recorded practice can still support familiarity.'} Last successful collection: {stamp(player.lastPublicSuccessAt)}.</p>
        <div className="dg-chips">{player.publicHeroes.slice(0, 8).map(hero => <span key={hero.id}><HeroDisplay heroId={hero.id} heroName={names.get(hero.id)} iconSize={22} />{hero.games} games · {winRate(hero)}</span>)}</div>
        {!player.publicGames && <p className="dg-muted">No observed public games in this window. Collection gaps and private profiles are not treated as poor performance.</p>}
      </details>;
    })}</section>
    <section className="dg-panel"><h2>{team.name} · team tendencies</h2><p className="dg-muted">{team.games} historical games before the cutoff. Team-ID history can include earlier lineups.</p>
      <div className="dg-table-wrap"><table><thead><tr><th>Hero</th><th>Picks / games</th><th>Pick rate</th><th>W–L</th><th>Opening picks</th></tr></thead><tbody>
        {Object.entries(team.heroes).sort((a, b) => b[1].picks - a[1].picks).slice(0, 15).map(([id, h]) => <tr key={id}>
          <td><HeroDisplay heroId={Number(id)} heroName={names.get(Number(id))} iconSize={24} /></td><td>{h.picks}/{team.games}</td><td>{team.games ? (100 * h.picks / team.games).toFixed(1) : 0}%</td><td>{h.wins}–{h.picks - h.wins}</td><td>{h.firstPicks}</td></tr>)}
      </tbody></table></div>{!team.games && <p>New team: recommendations use confirmed players' history and public practice.</p>}
      <h3>Common bans</h3><div className="dg-chips">{Object.entries(team.bans).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id, count]) =>
        <span key={id}><HeroDisplay heroId={Number(id)} heroName={names.get(Number(id))} iconSize={22} />{count}</span>)}</div>
      <details><summary>Observed hero pairs · at least five games</summary><div className="dg-table-wrap"><table><thead><tr><th>Pair</th><th>Games</th><th>Raw win rate</th><th>Retained outcomes</th><th>Adjusted win rate</th></tr></thead><tbody>
        {Object.entries(team.pairs).filter(([, p]) => p.games >= 5).sort((a, b) => b[1].games - a[1].games).slice(0, 10).map(([key, p]) => <tr key={key}>
          <td>{key.split(':').map(id => names.get(Number(id))).join(' + ')}</td><td>{p.games}</td><td>{winRate(p)}</td><td>{p.effectiveGames.toFixed(1)}</td><td>{p.effectiveGames>=5?`${(100*p.effectiveWins/p.effectiveGames).toFixed(1)}%`:"Insufficient"}</td></tr>)}
      </tbody></table></div><p className="dg-muted">Historical associations can reflect team strength and player choices.</p></details>
    </section></div>
    {canManageProfiles && <section className="dg-panel"><h2>League hero profiles</h2><p className="dg-muted">Owner-managed positions and capabilities for patch {data.meta.current?.key || 'unknown'}. These shared profiles are separate from each team's private pool notes. Unclassified heroes stay unknown in composition analysis.</p>
      <Select inputId="dg-profile-hero" aria-label="Hero profile" styles={styles} options={data.heroes.map(option)}
        value={data.heroes.some(h => h.id === heroId) ? option(data.heroes.find(h => h.id === heroId)) : null} onChange={v => setHeroId(v.value)} />
      <form onSubmit={saveProfile}><fieldset><legend>Positions</legend><div className="dg-checks">{[1, 2, 3, 4, 5].map(role => <label key={role}>
        <input type="checkbox" checked={roles.includes(role)} onChange={() => setRoles(toggle(roles, role))} />Position {role}</label>)}</div></fieldset>
        <fieldset><legend>Composition traits</legend><div className="dg-checks">{TRAITS.map(tag => <label key={tag}><input type="checkbox" checked={tags.includes(tag)} onChange={() => setTags(toggle(tags, tag))} />{tag}</label>)}</div></fieldset>
        <button disabled={busy || !heroId || !data.meta.current} type="submit">{busy ? 'Saving…' : 'Save hero profile'}</button></form>
    </section>}
  </div>;
}

export default function DraftGodPage() {
  const { user, loading: authLoading } = useAuth();
  const allowed = Boolean(user?.canDraftGod), localKey = `draftgod:last-open:${user?.accountId}`;
  const [setup, setSetup] = useState(null), [config, setConfig] = useState(null), [doc, setDoc] = useState(null);
  const [data, setData] = useState(null), [tab, setTab] = useState('matchup'), [drafts, setDrafts] = useState([]);
  const [workspaces, setWorkspaces] = useState([]), [workspaceId, setWorkspaceId] = useState(0), [canManage, setCanManage] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [saveStatus, setSaveStatus] = useState(''), [conflict, setConflict] = useState(false);
  const [tick, setTick] = useState(0), [heroId, setHeroId] = useState(''), [playerId, setPlayerId] = useState('');
  const [editing, setEditing] = useState(null), [formatText, setFormatText] = useState(DEFAULT_FORMAT.actions.join(' '));
  const saved = useRef(null), inFlight = useRef(false), latest = useRef(null), generation = useRef(0);
  latest.current = doc;
  const activeWorkspace = workspaces.find(w => w.id === workspaceId);
  const canEdit = doc ? doc.canEdit !== false : canManage || activeWorkspace?.canEdit;
  const refreshList = useCallback(async (scope = workspaceId) => setDrafts((await request(`/drafts?workspaceId=${scope}`)).drafts), [workspaceId]);
  const refreshWorkspaces = useCallback(async () => { const result = await request('/workspaces'); setWorkspaces(result.workspaces); setCanManage(result.canManage); }, []);
  const install = useCallback(async (document, token, signal, nextTab = 'scout') => {
    const scope = document.workspaceId || 0;
    const [catalog, context] = await Promise.all([request(`?seasonId=${document.state.config.seasonId}${scope ? `&workspaceId=${scope}` : ''}`),
      request('/context', { method: 'POST', body: JSON.stringify({ config: document.state.config, workspaceId: scope || null }) })]);
    if (token !== generation.current || signal?.aborted) return;
    saved.current = { id: document.id, signature: signature(document), revision: document.revision };
    setSetup(catalog); setData(context); setConfig(document.state.config); setDoc(document); setWorkspaceId(scope);
    setFormatText(document.state.config.format.actions.join(' ')); setConflict(false); setSaveStatus(document.canEdit === false ? 'View only' : 'Saved');
    setEditing(null); setHeroId(''); setPlayerId(''); setTab(nextTab);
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
  useEffect(() => {
    if (!allowed || !doc || doc.canEdit === false || conflict || signature(doc) === saved.current?.signature) return undefined;
    setSaveStatus('Unsaved changes');
    const timer = setTimeout(async () => {
      if (inFlight.current) return;
      inFlight.current = true; const id = doc.id, sentSignature = signature(doc); setSaveStatus('Saving…');
      try {
        const updated = await request(`/drafts/${id}`, { method: 'PATCH', body: JSON.stringify({ name: doc.name, state: doc.state, revision: saved.current.revision }) });
        if (latest.current?.id !== id) return;
        saved.current = { id, signature: sentSignature, revision: updated.revision };
        setDoc(current => current?.id === id ? { ...current, revision: updated.revision } : current); setSaveStatus('Saved'); setTick(n => n + 1);
      } catch (e) { if (latest.current?.id === id) { setSaveStatus('Save failed'); setError(e.message); if (e.status === 409) setConflict(true); } }
      finally { inFlight.current = false; }
    }, 750);
    return () => clearTimeout(timer);
  }, [allowed, doc, conflict, tick]);
  useEffect(() => {
    if (!doc || signature(doc) === saved.current?.signature) return undefined;
    const warn = e => { e.preventDefault(); e.returnValue = ''; }; window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [doc]);
  const liveConfig = doc?.state.config, liveBoard = doc?.state.board, poolNotes = doc?.state.plan?.pools;
  const plannedData = useMemo(() => data && liveConfig ? applyDraftPlan(data, liveConfig, poolNotes ? { pools: poolNotes } : undefined) : data, [data, liveConfig, poolNotes]);
  const model = useMemo(() => plannedData && liveConfig ? analyzeDraft(plannedData, liveConfig, liveBoard) : null, [plannedData, liveConfig, liveBoard]);
  const recommendationModel = useMemo(() => model && editing !== null ? analyzeDraft(plannedData, liveConfig, liveBoard.slice(0, editing)) : model, [model, editing, plannedData, liveConfig, liveBoard]);
  const action = editing !== null ? model?.sequence[editing] : model?.action;
  const heroes = useMemo(() => { if (!data || !doc) return []; const used = new Set(doc.state.board.filter((_, i) => i !== editing).map(row => row.heroId)); return data.heroes.filter(h => !used.has(h.id)); }, [data, doc, editing]);
  const canLeave = () => !inFlight.current && (!doc || signature(doc) === saved.current?.signature || window.confirm('This plan has unsaved changes. Continue without saving them?'));
  async function selectWorkspace(scope) {
    if (!canLeave()) return; setBusy(true); setError(''); ++generation.current;
    try { const catalog = await request(scope ? `?workspaceId=${scope}` : ''); setWorkspaceId(scope); setSetup(catalog); setConfig(initialConfig(catalog)); setDoc(null); setData(null); saved.current = null; setTab('matchup'); await refreshList(scope); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function refreshContext(nextConfig) {
    if (!canEdit) return;
    setBusy(true);
    try { const context = await request('/context', { method: 'POST', body: JSON.stringify({ config: nextConfig, workspaceId: doc.workspaceId }) }); setData(context); setDoc(current => ({ ...current, state: { ...current.state, config: nextConfig, modelVersion: MODEL_VERSION } })); }
    finally { setBusy(false); }
  }
  async function chooseSeason(id) {
    setBusy(true); setError(''); try { const catalog = await request(`?seasonId=${id}`); setSetup(catalog); setConfig(initialConfig(catalog)); setFormatText(DEFAULT_FORMAT.actions.join(' ')); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  function chooseTeam(side, key) { const team = setup.teams.find(t => t.key === key); setConfig(current => ({ ...current, [side === 'our' ? 'ourTeam' : 'opponentTeam']: key, lineups: { ...current.lineups, [side]: (team?.roster.players || []).slice(0, 5).map((p, index) => ({ id: p.id, role: index + 1 })) } })); }
  async function startDraft(e) {
    e.preventDefault(); if (!canLeave()) return; setBusy(true); setError(''); const token = ++generation.current;
    try {
      let scope = workspaceId;
      if (!scope) { scope = (await request('/workspaces', { method: 'POST', body: JSON.stringify({ seasonId: config.seasonId, teamKey: config.ourTeam }) })).workspace.id; await refreshWorkspaces(); }
      const format = { id: formatText.trim() === DEFAULT_FORMAT.actions.join(' ') ? DEFAULT_FORMAT.id : 'custom-v1', name: 'League draft', actions: formatText.trim().toUpperCase().split(/\s+/) };
      validateFormat(format); const state = { version: 1, modelVersion: MODEL_VERSION, config: { ...config, format }, plan: emptyDraftPlan(), board: [], undo: [], redo: [] }; validateDraftState(state);
      const context = await request('/context', { method: 'POST', body: JSON.stringify({ config: state.config, workspaceId: scope }) });
      const name = `${context.teams[config.ourTeam].name} vs ${context.teams[config.opponentTeam].name}`.slice(0, 100);
      const created = await request('/drafts', { method: 'POST', body: JSON.stringify({ name, state, workspaceId: scope, inheritPools: true }) }); if (generation.current !== token) return;
      saved.current = { id: created.id, signature: signature(created), revision: created.revision }; setWorkspaceId(scope); setData(context); setDoc(created); setConflict(false); setSaveStatus('Saved'); setTab('scout'); setEditing(null); setHeroId(''); setPlayerId('');
      try { localStorage.setItem(localKey, String(created.id)); } catch { /* Optional browser preference. */ } await refreshList(scope);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function openDraft(id) { if (!canLeave()) return; setBusy(true); setError(''); const token = ++generation.current; try { await install(await request(`/drafts/${id}`), token); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  async function cloneDraft() { if (!doc || !canEdit) return; setBusy(true); setError(''); const token = ++generation.current;
    try { const copy = await request('/drafts', { method: 'POST', body: JSON.stringify({ workspaceId: doc.workspaceId, name: `${doc.name.slice(0, 85)} · alternative`, state: doc.state }) }); await install(copy, token, null, 'live'); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  function changePlan(nextPlan) { if (!canEdit) return; try { validateDraftState({ ...doc.state, plan: nextPlan }); setDoc(current => ({ ...current, state: { ...current.state, plan: nextPlan } })); } catch (e) { setError(e.message); } }
  function changeBoard(board) {
    if (!canEdit) return;
    try { const next = { ...doc.state, board, undo: [...(doc.state.undo || []), doc.state.board].slice(-40), redo: [] }; validateDraftState(next);
      if (!analyzeDraft(plannedData, next.config, next.board).valid) throw new Error('These picks cannot be assigned to different players in their configured positions. Adjust the player assignment or confirm your own comfort pool.');
      setDoc(current => ({ ...current, state: next })); setEditing(null); setHeroId(''); setPlayerId(''); setError('');
    } catch (e) { setError(e.message); }
  }
  function applyHero(id) { if (!action || !id) return; const entry = { heroId: Number(id), playerId: action.type === 'pick' ? Number(playerId) || null : null }; const next = [...doc.state.board]; if (editing !== null) next[editing] = entry; else next.push(entry); changeBoard(next); }
  function travel(direction) { if (!canEdit) return; const stack = doc.state[direction] || []; if (!stack.length) return; const other = direction === 'undo' ? 'redo' : 'undo';
    setDoc(current => ({ ...current, state: { ...current.state, board: stack.at(-1), [direction]: stack.slice(0, -1), [other]: [...(current.state[other] || []), current.state.board].slice(-40) } })); setEditing(null); setHeroId(''); setPlayerId(''); }
  if (authLoading) return <p>Loading…</p>;
  if (!allowed) return <Navigate to="/" replace />;
  return <div className={`ui-page dg-page${['live', 'game'].includes(tab) ? ' dg-live-page' : ''}`}>
    <header className="dg-header"><div><h1>Draft God</h1><p className="dg-muted">{activeWorkspace?.name || 'Private workspace'} · {canEdit ? 'Editor' : 'View only'}</p></div>
      {doc && <div className="dg-save"><label htmlFor="dg-draft-name">Plan name</label><input id="dg-draft-name" maxLength={100} value={doc.name} disabled={!canEdit} onChange={e => setDoc(current => ({ ...current, name: e.target.value }))} />
        <span role="status">{saveStatus}</span>{canEdit ? <button disabled={busy || inFlight.current} onClick={cloneDraft}>Save alternative</button> : <button disabled={busy} onClick={() => openDraft(doc.id)}>Refresh plan</button>}{saveStatus === 'Save failed' && !conflict && <button onClick={() => setTick(n => n + 1)}>Retry save</button>}</div>}
    </header>
    {['matchup', 'saved'].includes(tab) && <div className="dg-workspace-bar"><label>Team workspace<select aria-label="Team workspace" value={workspaceId} disabled={busy || inFlight.current} onChange={e => selectWorkspace(Number(e.target.value))}>
      {canManage && <option value={0}>New matchup / private archive</option>}{workspaces.map(w => <option key={w.id} value={w.id}>{w.name}{w.canEdit ? '' : ' · view only'}</option>)}</select></label>
      <span className="dg-muted">{activeWorkspace ? 'Private to invited members' : 'New team plans begin private to you'}</span></div>}
    {error && <div className="dg-error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    {conflict && <p role="alert" className="dg-warning">Autosave paused: another tab changed this plan. Reopen the saved version or save an alternative.</p>}
    <nav className="ui-tabs dg-tabs" aria-label="Draft God sections">{[['matchup', 'Matchup'], ['scout', 'Scout & plan'], ['live', 'Practice draft'], ['game', 'Live game draft'], ['saved', 'Saved plans'], ['analysis', 'Analysis']].map(([key, label]) =>
      <button key={key} className="ui-tab" aria-pressed={tab === key} disabled={!['matchup', 'saved'].includes(key) && (!doc || busy)} onClick={() => setTab(key)}>{label}</button>)}</nav>
    {busy && <p role="status">Loading workspace…</p>}
    {tab === 'matchup' && <section className="dg-panel"><h2>Prepare a matchup</h2>{setup && config ? <form onSubmit={startDraft}>
      <div className="dg-settings"><label>Season<select disabled={busy || Boolean(workspaceId)} value={setup.seasonId || ''} onChange={e => chooseSeason(Number(e.target.value))}>{setup.seasons.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        {['our', 'opponent'].map(side => <label key={side}>{side === 'our' ? 'Our team' : 'Opponent'}<select disabled={busy || side === 'our' && Boolean(workspaceId)} value={config[side === 'our' ? 'ourTeam' : 'opponentTeam']} onChange={e => chooseTeam(side, e.target.value)}>
          <option value="">Select team</option>{setup.teams.filter(t => side === 'our' || t.key !== config.ourTeam).map(t => <option key={t.key} value={t.key}>{t.group ? `${t.group} · ` : ''}{t.name}</option>)}</select></label>)}</div>
      <details className="dg-lineup-confirm" open={!config.lineups.our.length || !config.lineups.opponent.length}><summary>Confirm players & positions</summary><div className="dg-two-columns">{['our', 'opponent'].map(side => <LineupEditor key={`${setup.seasonId}:${side}:${config[side === 'our' ? 'ourTeam' : 'opponentTeam']}`} side={side} config={config} setup={setup} knownPlayers={Object.values(data?.players || {})} onChange={setConfig} disabled={busy} />)}</div></details>
      <details className="dg-format"><summary>Pick order & advanced setup</summary><div className="dg-settings"><label>Pick order<select value={String(config.firstPick)} onChange={e => setConfig({ ...config, firstPick: e.target.value === 'true' })}><option value="true">We have first pick</option><option value="false">We have second pick</option></select></label>
        <label>Data cutoff<input type="datetime-local" required value={localTime(config.asOf)} onChange={e => { if (e.target.value) setConfig({ ...config, asOf: new Date(e.target.value).toISOString() }); }} /></label></div>
        <label>Draft sequence<textarea rows={2} value={formatText} onChange={e => setFormatText(e.target.value)} /></label><button type="button" onClick={() => setFormatText(DEFAULT_FORMAT.actions.join(' '))}>Restore league CM order</button></details>
      <button type="submit" className="ui-button-primary" disabled={busy || !canEdit || setup.teams.length < 2}>Create match plan</button>
      <p className="dg-muted">Lineups populate from the selected teams. Plans stay private until workspace members are added.</p>
    </form> : !busy && <p>No seasons available yet.</p>}</section>}
    {tab === 'saved' && <div className="dg-preparation"><section className="dg-panel"><div className="dg-controls"><h2>Saved plans</h2><button disabled={busy} onClick={() => refreshList().catch(e => setError(e.message))}>Refresh plans</button></div>
      {!drafts.length && <p className="dg-muted">Create a matchup to start a saved preparation plan.</p>}<div className="dg-saved-list">{drafts.map(d => <article key={d.id}><div><strong>{d.name}</strong><small>Updated {stamp(d.updatedAt)}{d.canEdit === false ? ' · view only' : ''}</small></div><button disabled={busy || inFlight.current} onClick={() => openDraft(d.id)}>Open</button>
        {d.canEdit !== false && <button disabled={busy || inFlight.current} onClick={async () => { if (!window.confirm(`Delete plan “${d.name}”?`)) return; try { await request(`/drafts/${d.id}`, { method: 'DELETE' }); if (doc?.id === d.id) { setDoc(null); setData(null); saved.current = null; } await refreshList(); } catch (e) { setError(e.message); } }}>Delete</button>}</article>)}</div>
    </section>{canManage && workspaceId > 0 && <DraftWorkspaceAccess workspaceId={workspaceId} request={request} report={setError} onUpdated={refreshWorkspaces} />}</div>}
    {doc && data && model && !['matchup', 'saved'].includes(tab) && <>
      <section className="dg-context-bar"><strong>{data.teams[doc.state.config.ourTeam].name} vs {data.teams[doc.state.config.opponentTeam].name}</strong><span>{data.season.name}</span>
        <details><summary>Scouting updated {stamp(data.analytics?.generatedAt || data.generatedAt)}{data.analytics?.stale ? ' · refresh overdue' : ''}</summary><p>Data before {stamp(data.asOf)} · {data.coverage.matches} historical games · Public collection: {data.coverage.public.status}. Private profiles and missing games are not treated as poor performance. Historical positions are not inferred from today's roster order.</p></details></section>
      {tab === 'scout' && <DraftPrep key={doc.id} data={data} config={doc.state.config} plan={doc.state.plan} canEdit={canEdit} busy={busy} report={setError} onChange={changePlan} onDraft={() => setTab('live')} onRefresh={() => refreshContext({ ...doc.state.config, asOf: new Date().toISOString() }).catch(e => setError(e.message))} />}
      {tab === 'game' && <DraftGame key={doc.id} data={plannedData} config={doc.state.config} plan={doc.state.plan} onPlan={() => setTab('scout')} />}
      {tab === 'analysis' && <><p className="dg-muted">Advanced observations and experimental models. Prediction scores are not win probabilities.</p><DraftIntelligence data={data} config={doc.state.config} model={model} request={request} onRefresh={refreshContext} report={setError} busy={busy || !canEdit} canManageProfiles={canManage} />
        <details className="dg-panel dg-detailed-scouting"><summary>Detailed player history & hero profiles</summary><Scouting data={data} config={doc.state.config} report={setError} canManageProfiles={canManage} onProfileSaved={(id, profile) => setData(current => ({ ...current, heroProfiles: { ...current.heroProfiles, [id]: profile } }))} /></details></>}
      {tab === 'live' && <DraftLive data={plannedData} state={doc.state} model={model} recommendationModel={recommendationModel} action={action} busy={busy || !canEdit} editing={editing} heroId={heroId} playerId={playerId} heroes={heroes}
        onHeroChange={setHeroId} onPlayerChange={setPlayerId} onConfirm={() => applyHero(Number(heroId))} onPlan={() => setTab('scout')} onEdit={index => { const slot = doc.state.board[index]; setEditing(index); setHeroId(String(slot.heroId)); setPlayerId(String(slot.playerId || '')); }}
        onCancelEdit={() => { setEditing(null); setHeroId(''); setPlayerId(''); }} onTravel={travel} onClear={() => { if (window.confirm('Clear this board? You can undo this change.')) changeBoard([]); }} />}
    </>}
  </div>;
}
