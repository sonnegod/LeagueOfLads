import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import HeroDisplay from '../components/HeroDisplay';
import { useLiveMatches } from '../context/liveMatches';
import { DRAFT_PLAN_PHASES } from '../../../shared/draftPlan.js';
import { inferDraftSide, observedGameDraft, gameDraftPhase, gameDraftInsights } from '../../../shared/draftGame.js';

const physicalSides = ['radiant', 'dire'];
const time = value => value ? new Date(value.endsWith('Z') || /[+-]\d\d:\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`).toLocaleTimeString() : 'Not yet observed';

export default function DraftGame({ data, config, plan, onPlan }) {
  const live = useLiveMatches(), { watch } = live;
  useEffect(() => watch(), [watch]);
  const [choice, setChoice] = useState(''), [sideChoice, setSideChoice] = useState(''), [firstPick, setFirstPick] = useState(config.firstPick);
  const [lastMatch, setLastMatch] = useState(null), [focused, setFocused] = useState(null), [now, setNow] = useState(Date.now);
  const matches = useMemo(() => (live.data?.matches || []).filter(m => !data.season.leagueId || Number(m.LeagueId) === Number(data.season.leagueId))
    .sort((a, b) => Number(Boolean(inferDraftSide(b, data, config))) - Number(Boolean(inferDraftSide(a, data, config)))), [live.data, data, config]);
  const suggested = matches.filter(m => inferDraftSide(m, data, config));
  const matchId = choice || (lastMatch ? String(lastMatch.MatchId) : suggested.length === 1 ? String(suggested[0].MatchId) : '');
  const current = matches.find(m => String(m.MatchId) === matchId);
  useEffect(() => { if (current) setLastMatch(current); }, [current]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(timer); }, []);
  const match = current || (String(lastMatch?.MatchId) === matchId ? lastMatch : null);
  const detectedSide = match && inferDraftSide(match, data, config);
  const ourSide = sideChoice || detectedSide;
  const gameConfig = useMemo(() => ({ ...config, firstPick }), [config, firstPick]);
  const observed = useMemo(() => observedGameDraft(match, ourSide), [match, ourSide]);
  const phase = useMemo(() => ourSide ? gameDraftPhase(observed, gameConfig) : null, [observed, gameConfig, ourSide]);
  const insights = useMemo(() => gameDraftInsights(data, gameConfig, plan, observed), [data, gameConfig, plan, observed]);
  const names = useMemo(() => new Map(data.heroes.map(h => [h.id, h.name])), [data.heroes]);
  const highlighted = new Set([...insights.threats, ...insights.responses].map(row => row.heroId));
  const observedAt = match?.LastUpdated;
  const age = observedAt ? now - Date.parse(/[Zz]|[+-]\d\d:\d\d$/.test(observedAt) ? observedAt : `${observedAt.replace(' ', 'T')}Z`) : Infinity;
  const stale = Boolean(match) && (!current || age > 30000 || !['live', 'polling'].includes(live.connection));
  const heroButton = (heroId, caption, className = '') => <button type="button" key={heroId} data-hero-id={heroId}
    className={`dg-game-hero ${focused === heroId ? 'dg-game-focused' : ''} ${highlighted.has(heroId) ? 'dg-game-highlighted' : ''} ${className}`}
    title={`${names.get(heroId) || `Hero ${heroId}`} · ${caption}`} aria-label={`${names.get(heroId) || `Hero ${heroId}`}: ${caption}`}
    aria-pressed={focused === heroId} onClick={() => setFocused(old => old === heroId ? null : heroId)}>
    <HeroDisplay heroId={heroId} heroName={names.get(heroId)} iconSize={32} showName={false} link={false} />
  </button>;
  const matchupCard = (row, threat) => <article className="dg-game-insight" key={row.heroId}>
    <div>{heroButton(row.heroId, threat ? 'Potential ban' : 'Potential response')}<strong>{names.get(row.heroId)}</strong>{row.planned && <small>Planned ban</small>}</div>
    <p>Against <strong>{names.get(row.matchup.againstId)}</strong>: {row.matchup.wins} wins in {row.matchup.games} league games.</p>
    <small>{row.matchup.retained.toFixed(1)} retained games · {row.matchup.retained < 10 ? 'Limited sample' : 'Historical association'}</small>
    {row.playerId && <small>{data.players[row.playerId]?.name || row.playerId}{row.signals ? ` · ${row.signals.practice.toFixed(0)} retained league practice games` : ''}</small>}
  </article>;

  return <div className="dg-game-workspace">
    <section className="dg-panel dg-game-connection">
      <div className="dg-board-heading"><h2>Live game draft</h2><span className={stale ? 'dg-warning' : 'dg-muted'} role="status">{stale ? 'Last observed state' : live.connection === 'live' ? 'Live updates connected' : live.connection === 'polling' ? 'Polling updates' : live.connection === 'paused' ? 'Updates paused in background' : 'Connecting / retrying'}</span></div>
      <div className="dg-settings">
        <label>Game<select aria-label="Live draft game" value={matchId} onChange={e => { setChoice(e.target.value); setSideChoice(''); setFocused(null); setLastMatch(null); }}>
          <option value="">{suggested.length > 1 ? 'Choose a game for this matchup' : 'Choose a live game'}</option>
          {matches.map(m => <option key={m.MatchId} value={m.MatchId}>{inferDraftSide(m, data, config) ? '★ ' : ''}{m.RadiantTeamName || 'Radiant'} vs {m.DireTeamName || 'Dire'} · {m.MatchId}</option>)}
          {!current && lastMatch && <option value={lastMatch.MatchId}>Last observed game · {lastMatch.MatchId}</option>}
        </select></label>
        <label>Our team is<select aria-label="Our live team side" value={sideChoice} onChange={e => { setSideChoice(e.target.value); setFocused(null); }}>
          <option value="">{detectedSide ? `Detected: ${detectedSide === 'radiant' ? 'Radiant' : 'Dire'}` : 'Choose Radiant or Dire'}</option>
          <option value="radiant">Radiant</option><option value="dire">Dire</option>
        </select></label>
        <label>Captain’s Mode order<select aria-label="Live draft pick order" value={String(firstPick)} onChange={e => setFirstPick(e.target.value === 'true')}><option value="true">We have first pick</option><option value="false">We have second pick</option></select></label>
      </div>
      {live.error && <p className="dg-warning">{live.error}</p>}
      {!matches.length && !match && <p className="dg-muted">Waiting for a live league game. Your preparation stays available below; practice drafts have their own tab.</p>}
      {matches.length > 0 && !match && <p className="dg-muted">Choose the game to follow. ★ marks a linked team ID or roster match.</p>}
      {match && <p className="dg-game-feed-note"><Link to={`/live`}>Match {match.MatchId} ↗</Link><span>Last checked {time(observedAt)}{match.StreamDelaySeconds > 0 ? ` · Feed delay ${match.StreamDelaySeconds}s` : ''}</span>
        {!current ? <span className="dg-warning">Game left the live feed. Keeping its last observed draft.</span> : stale ? <span className="dg-warning">Updates delayed; showing the last available data.</span> : null}</p>}
    </section>
    <div className="dg-game-columns">
      <div className="dg-game-main">
        {match && !ourSide && <p className="dg-warning" role="status">Select our team’s side to map this game to the prepared matchup.</p>}
        {match && ourSide && <section className="dg-panel dg-game-observed">
          <div className="dg-board-heading"><h2>Observed picks & bans</h2><span className="dg-muted">{phase?.complete ? 'Draft complete' : phase?.action ? `${phase.action.side === 'our' ? 'Our' : 'Opponent'} ${phase.action.type} · ${phase.phase || `phase ${phase.number}`}` : 'Phase not confirmed'}</span></div>
          <div className="dg-game-teams">{['our', 'opponent'].map(side => {
            const physical = side === 'our' ? ourSide : physicalSides.find(s => s !== ourSide);
            return <article className={`dg-game-team dg-${side}-team`} key={side}><header><small>{side === 'our' ? 'Our team' : 'Opponent'} · {physical === 'radiant' ? 'Radiant' : 'Dire'}</small><h3>{data.teams[side === 'our' ? config.ourTeam : config.opponentTeam].name}</h3></header>
              {['pick', 'ban'].map(type => <div className="dg-game-observed-row" key={type}><h4>{type === 'pick' ? 'Picks' : 'Bans'}</h4><div className="dg-plan-icon-list">{observed.filter(p => p.side === side && p.type === type).map(p => heroButton(p.heroId, `${side === 'our' ? 'Our' : 'Opponent'} ${type}`))}</div>
                {!observed.some(p => p.side === side && p.type === type) && <small className="dg-muted">None observed</small>}</div>)}
            </article>;
          })}</div>
          <p className="dg-game-footnote">Phase follows the selected CM order when observed counts match. Feed rows are shown by team; unknown action order stays unassigned.</p>
        </section>}
        <section className="dg-panel dg-game-plan"><div className="dg-board-heading"><h2>Our draft plan</h2><button type="button" onClick={onPlan}>Edit preparation</button></div>
          {plan?.goals && <p className="dg-draft-goal">{plan.goals}</p>}
          {['pick', 'ban'].map(kind => <section className={`dg-plan-group dg-plan-${kind}`} key={kind}><h3>{kind === 'pick' ? 'Picks' : 'Bans'}</h3>
            <div className="dg-plan-phases">{Object.entries(DRAFT_PLAN_PHASES).map(([key, label]) => {
              const targets = insights.targets.filter(t => t.section === `${kind}-${key}`);
              return <div key={key} className={`dg-plan-category${phase?.phase === key && phase.action?.type === kind ? ' dg-game-current-phase' : ''}`}><h4>{label}</h4>
                <div className="dg-plan-icon-list">{targets.map(row => heroButton(row.heroId, row.taken ? `${row.taken.side === 'our' ? 'Our' : 'Opponent'} ${row.taken.type === 'ban' ? 'ban' : 'pick'}` : 'Available', row.taken ? `dg-game-taken dg-game-taken-${row.taken.type}` : ''))}</div>
                {!targets.length && <small className="dg-muted">No heroes planned</small>}
              </div>;
            })}</div></section>)}
          <p className="dg-game-footnote">Taken heroes are dimmed; crossed heroes are banned. Amber marks a hero in matchup insights. Select an icon to focus its history.</p>
          {plan?.notes && <p className="dg-draft-goal">{plan.notes}</p>}
        </section>
        {focused && <section className="dg-panel dg-game-focus" aria-label="Focused hero"><div className="dg-board-heading"><h2>{names.get(focused) || `Hero ${focused}`}</h2><button type="button" onClick={() => setFocused(null)}>Clear focus</button></div>
          <div className="dg-two-columns">{['our', 'opponent'].map(side => <div key={side}><h3>{side === 'our' ? 'Our practice' : 'Opponent practice'}</h3>{config.lineups[side].flatMap(p => {
            const player = data.players[p.id], league = player.heroes.find(h => h.id === focused), pub = player.publicHeroes.find(h => h.id === focused);
            return league || pub || player.confirmedHeroes?.includes(focused) ? [<p key={p.id}><strong>{player.name}</strong><small>{league?.games || 0} league games · {pub?.recentGames ?? pub?.recentPracticeGames?.toFixed(1) ?? 0} recent public games{!player.publicFresh ? ' · public collection stale' : ''}{player.confirmedHeroes?.includes(focused) ? ' · Captain confirmed' : ''}</small></p>] : [];
          })}<small className="dg-muted">Only observed history and captain confirmations are shown.</small></div>)}</div>
        </section>}
      </div>
      <aside className="dg-panel dg-game-insights" aria-label="Live draft insights">
        <h2>Draft insights</h2>
        {!match || !ourSide ? <p className="dg-muted">Connect a game and confirm our side to see insights for its picks and bans.</p> : <>
          <h3>Potential bans against our picks</h3>{insights.threats.map(row => matchupCard(row, true))}
          {!insights.threats.length && <p className="dg-muted">No supported matchup threats among available opponent options yet.</p>}
          <h3>Our responses to their picks</h3>{insights.responses.map(row => matchupCard(row, false))}
          {!insights.responses.length && <p className="dg-muted">No supported matchup responses among our available options yet.</p>}
          <h3>Opponent phase habits</h3>{insights.phaseHabits.map(row => <article key={`${row.heroId}:${row.phase}`} className="dg-game-insight"><div>{heroButton(row.heroId, `Opponent pick phase ${row.phase}`)}<strong>{names.get(row.heroId)}</strong></div><p>Picked in phase {row.phase} in {row.games} of {row.drafts} recorded drafts with this roster.</p></article>)}
          {!insights.phaseHabits.length && <p className="dg-muted">No repeated phase pattern with verified draft order yet.</p>}
          <details className="dg-game-likely"><summary>Other opponent pool options</summary>{insights.predictions.map(row => <article className="dg-game-insight" key={row.heroId}><div>{heroButton(row.heroId, 'Opponent pool option')}<strong>{names.get(row.heroId)}</strong></div><small>{data.players[row.playerId]?.name} · {row.evidence.label} player evidence</small></article>)}{!insights.predictions.length && <p className="dg-muted">No supported remaining pool options.</p>}</details>
          <p className="dg-game-footnote">Matchup insights use league history, adjusted for sample size and the hero’s baseline. They describe observed results, not guaranteed counters. Phase habits require recorded draft order; missing data produces no claim.</p>
        </>}
      </aside>
    </div>
  </div>;
}
