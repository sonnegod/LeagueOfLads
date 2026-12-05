import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveMatches } from '../../context/liveMatches';
import { inferDraftSide, observedGameDraft, gameDraftPhase } from '../../../../shared/draftGame.js';
import HeroChip from './HeroChip';
import WhoIsLeft from './WhoIsLeft';
import { useWorkspace } from './workspace';
import { phaseHabits, SIDES, teamOf } from './scouting';

const parse = value => Date.parse(/[Zz]|[+-]\d\d:\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
const time = value => value ? new Date(parse(value)).toLocaleTimeString() : 'Not yet observed';
const PHASE = { early: 1, middle: 2, late: 3 };

// Follow a league game's draft from the live feed. Picks and bans fill in as they are observed;
// the plan on the right dims what is gone, and "Who's left" narrows to the players still to pick.
export default function LiveGame({ onDraftState }) {
  const { data, config } = useWorkspace();
  const live = useLiveMatches(), { watch } = live;
  useEffect(() => watch(), [watch]);
  const [choice, setChoice] = useState(''), [sideChoice, setSideChoice] = useState(''), [firstPick, setFirstPick] = useState(config.firstPick);
  const [lastMatch, setLastMatch] = useState(null), [now, setNow] = useState(Date.now);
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
  const used = useMemo(() => new Set(observed.map(row => row.heroId)), [observed]);
  const picks = useMemo(() => Object.fromEntries(SIDES.map(side => [side, observed.filter(r => r.side === side && r.type === 'pick')])), [observed]);
  const habits = useMemo(() => picks.opponent.length >= 5 ? [] : phaseHabits(data.teamDraftProfiles?.opponent, used), [data, used, picks]);
  // Tell the plan rail what is taken and which plan section is up now.
  const taken = useMemo(() => new Map(observed.map(row => [row.heroId, { side: row.side, type: row.type }])), [observed]);
  const section = phase?.action && phase.phase ? `${phase.action.type}-${phase.phase}` : null;
  useEffect(() => { onDraftState({ taken, currentSection: section }); }, [taken, section, onDraftState]);
  useEffect(() => () => onDraftState(null), [onDraftState]);
  const observedAt = match?.LastUpdated, age = observedAt ? now - parse(observedAt) : Infinity;
  const stale = Boolean(match) && (!current || age > 30000 || !['live', 'polling'].includes(live.connection));
  const status = stale ? 'Last observed state' : live.connection === 'live' ? 'Live updates connected' : live.connection === 'polling' ? 'Polling updates'
    : live.connection === 'paused' ? 'Updates paused in background' : 'Connecting…';
  const nextPhase = phase?.action?.type === 'pick' && phase.action.side === 'opponent' ? PHASE[phase.phase] : null;

  return <div className="dg-board-view">
    <section className="dg-card dg-live-connection">
      <header className="dg-card-header"><h3>Live game</h3><span className={stale ? 'dg-warning' : ''} role="status">{status}</span></header>
      <div className="dg-fields">
        <label>Game<select aria-label="Live draft game" value={matchId} onChange={e => { setChoice(e.target.value); setSideChoice(''); setLastMatch(null); }}>
          <option value="">{suggested.length > 1 ? 'Choose a game for this matchup' : 'Choose a live game'}</option>
          {matches.map(m => <option key={m.MatchId} value={m.MatchId}>{inferDraftSide(m, data, config) ? '★ ' : ''}{m.RadiantTeamName || 'Radiant'} vs {m.DireTeamName || 'Dire'} · {m.MatchId}</option>)}
          {!current && lastMatch && <option value={lastMatch.MatchId}>Last observed game · {lastMatch.MatchId}</option>}
        </select></label>
        <label>Our side<select aria-label="Our live team side" value={sideChoice} onChange={e => setSideChoice(e.target.value)}>
          <option value="">{detectedSide ? `Detected: ${detectedSide === 'radiant' ? 'Radiant' : 'Dire'}` : 'Choose Radiant or Dire'}</option>
          <option value="radiant">Radiant</option><option value="dire">Dire</option>
        </select></label>
        <label>Pick order<select aria-label="Live draft pick order" value={String(firstPick)} onChange={e => setFirstPick(e.target.value === 'true')}>
          <option value="true">We have first pick</option><option value="false">We have second pick</option></select></label>
      </div>
      {live.error && <p className="dg-warning">{live.error}</p>}
      {!matches.length && !match && <p className="dg-muted">Waiting for a live league game. The scouting tabs and the plan stay available meanwhile.</p>}
      {matches.length > 0 && !match && <p className="dg-muted">Choose the game to follow. ★ marks a linked team ID or roster match.</p>}
      {match && <p className="dg-live-feed"><Link to="/live">Match {match.MatchId} ↗</Link><span>Last checked {time(observedAt)}{match.StreamDelaySeconds > 0 ? ` · feed delay ${match.StreamDelaySeconds}s` : ''}</span>
        {!current ? <span className="dg-warning">Game left the live feed. Keeping its last observed draft.</span> : stale ? <span className="dg-warning">Updates delayed; showing the last data.</span> : null}</p>}
      {match && !ourSide && <p className="dg-warning" role="status">Select our side to map this game to the prepared matchup.</p>}
    </section>

    {match && ourSide && <section className="dg-card dg-live-observed">
      <header className="dg-card-header"><h3>Picks & bans</h3>
        <strong className={`dg-phase-badge dg-phase-${phase?.action?.type || (phase?.complete ? 'done' : 'unknown')}`}><span />{phase?.complete ? 'Draft complete' : phase?.action
          ? `${phase.action.side === 'our' ? 'Our' : 'Their'} ${phase.action.type} · ${phase.action.type} phase ${phase.number}` : 'Order not confirmed'}</strong></header>
      <div className="dg-live-teams">{SIDES.map(side => {
        const physical = side === 'our' ? ourSide : ourSide === 'radiant' ? 'dire' : 'radiant';
        return <article className={`dg-live-team dg-live-${side}`} key={side}>
          <header><small>{side === 'our' ? 'Us' : 'Them'} · {physical === 'radiant' ? 'Radiant' : 'Dire'}</small><h4>{teamOf(data, config, side).name}</h4></header>
          {['pick', 'ban'].map(type => {
            const rows = observed.filter(p => p.side === side && p.type === type);
            return <div className="dg-live-row" key={type}><h5>{type === 'pick' ? 'Picks' : 'Bans'}</h5>
              <div className="dg-chip-row">{rows.map(p => <HeroChip key={p.heroId} heroId={p.heroId} playerId={p.playerId} variant="icon" status={type === 'ban' ? 'taken-ban' : ''}
                label={`${side === 'our' ? 'Our' : 'Their'} ${type}${p.playerId && data.players[p.playerId] ? ` · ${data.players[p.playerId].name}` : ''}`} />)}</div>
              {!rows.length && <small className="dg-muted">None yet</small>}</div>;
          })}
        </article>;
      })}</div>
      <small className="dg-footnote">The phase follows the chosen pick order when the observed counts match it. The feed gives picks and bans by team, not their exact order.</small>
    </section>}

    {match && ourSide && <WhoIsLeft picks={picks} used={used} action={phase?.action || null} />}

    {match && ourSide && <section className="dg-card dg-live-habits">
      <header className="dg-card-header"><h3>Their phase habits</h3><span>available heroes this roster picked in the same phase 2+ times</span></header>
      <div className="dg-chip-grid">{habits.map(row => <HeroChip key={`${row.heroId}:${row.phase}`} heroId={row.heroId} className={nextPhase === row.phase ? 'dg-chip-next' : ''}
        caption={`Phase ${row.phase} · ${row.games} of ${row.drafts} drafts`} />)}</div>
      {!habits.length && <p className="dg-muted dg-empty">No repeated phase pattern among the heroes still available.</p>}
    </section>}
  </div>;
}
