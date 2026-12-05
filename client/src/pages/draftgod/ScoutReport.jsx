import { useLayoutEffect, useRef, useState } from 'react';
import Select from 'react-select';
import HeroChip from './HeroChip';
import PickPhases from './PickPhases';
import BanScouting from './BanScouting';
import PreviousDrafts from './PreviousDrafts';
import HeroRates from './HeroRates';
import Playstyle from './Playstyle';
import { useWorkspace } from './workspace';
import { heroCaption, otherSide, pickTiming, playerHeroes, teamOf, timingSummary } from './scouting';
import { selectStyles, stamp } from './api';

const CAREER_MIN_GAMES = 5, PAGES = 3;
const monthYear = value => {
  const date = new Date(value?.length === 10 ? `${value}T12:00:00` : value);
  return Number.isNaN(date.getTime()) ? 'date unknown' : date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
};

// A few heroes at a time, with numbered tabs down the right to flip to the next set. Later pages
// keep the first page's height so the card does not jump.
function HeroPages({ label, rows, perPage, render, className = '' }) {
  const [page, setPage] = useState(0), list = useRef(null), height = useRef(0);
  const pages = Math.ceil(rows.length / perPage), at = Math.min(page, Math.max(0, pages - 1));
  useLayoutEffect(() => {
    if (!list.current) return;
    if (at === 0) { list.current.style.minHeight = ''; height.current = list.current.offsetHeight; }
    else list.current.style.minHeight = `${height.current}px`;
  }, [at, rows]);
  if (!rows.length) return null;
  return <div className={pages > 1 ? 'dg-hero-pages' : undefined}>
    <div ref={list} className={`dg-chip-stack ${className}`}>{rows.slice(at * perPage, (at + 1) * perPage).map(render)}</div>
    {pages > 1 && <div className="dg-hero-pager" role="group" aria-label={`${label} pages`}>
      {Array.from({ length: pages }, (_, i) => <button key={i} type="button" aria-pressed={i === at} onClick={() => setPage(i)}
        aria-label={`${label}: heroes ${i * perPage + 1} to ${Math.min(rows.length, (i + 1) * perPage)}`}>{i + 1}</button>)}
    </div>}
  </div>;
}

function PlayerCard({ side, slot, timing }) {
  const { data, plan, setPlan, canEdit, busy } = useWorkspace();
  const player = data.players[slot.id], heroes = playerHeroes(data, slot.id), league = data.league;
  const season = heroes.filter(r => r.season > 0 || r.confirmed).sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.season - a.season || b.sincePatch - a.sincePatch).slice(0, 4 * PAGES);
  const pubs = heroes.filter(r => r.pubs > 0).sort((a, b) => b.pubs - a.pubs).slice(0, 4 * PAGES);
  // For awareness: heroes with a long league record from earlier seasons, even if played this season too.
  const career = heroes.filter(r => r.career - r.season >= CAREER_MIN_GAMES)
    .sort((a, b) => b.career - a.career || b.careerWins - a.careerWins || a.heroId - b.heroId).slice(0, 3 * PAGES);
  const pools = plan.pools[slot.id] || { include: [], exclude: [] }, summary = timingSummary(timing);
  const heroOptions = data.heroes.map(h => ({ value: h.id, label: h.name }));
  const togglePool = (heroId, exclude = false) => {
    const key = exclude ? 'exclude' : 'include', other = exclude ? 'include' : 'exclude';
    setPlan({ ...plan, pools: { ...plan.pools, [slot.id]: { [key]: pools[key].includes(heroId) ? pools[key].filter(h => h !== heroId) : [...pools[key], heroId], [other]: pools[other].filter(h => h !== heroId) } } });
  };
  return <article className="dg-player" data-player-id={slot.id}>
    <header><span className="dg-pos">{slot.role ? `Pos ${slot.role}` : 'Flex'}</span><h3 title={player.name}>{player.name}</h3>
      <a href={`https://www.dotabuff.com/players/${slot.id}`} target="_blank" rel="noreferrer" aria-label={`${player.name} on Dotabuff`}>Dotabuff ↗</a></header>
    <p className={`dg-timing dg-timing-${summary.kind}`} title={timing ? `Phase 1 / 2 / 3: ${timing.counts.join(' / ')} of ${timing.games} drafts` : undefined}>
      <span className="dg-timing-label">{summary.label}</span><span className="dg-timing-detail">{summary.detail}</span></p>
    <h4>League · this season <span>{player.seasonComfort?.games || 0} games</span></h4>
    <HeroPages label={`${player.name} this season`} rows={season} perPage={4} render={r => <HeroChip key={r.heroId} heroId={r.heroId} playerId={slot.id}
      caption={heroCaption(r, league, { season: true })} detail={r.season ? `${Math.round(100 * r.seasonWins / r.season)}% won` : ''} />} />
    {!season.length && <p className="dg-muted dg-empty">No league games this season.</p>}
    <h4>Pubs · last 30 days <span className={player.publicFresh ? '' : 'dg-warning'}>{player.publicFresh ? 'current' : 'stale'}</span></h4>
    <HeroPages label={`${player.name} pubs`} rows={pubs} perPage={4} render={r => <HeroChip key={r.heroId} heroId={r.heroId} playerId={slot.id}
      caption={`${r.pubs} pubs${r.league ? ` · ${r.league} league` : ''}`} />} />
    {!pubs.length && <p className="dg-muted dg-empty">No recent pubs{player.lastPublicSuccessAt ? ` · checked ${stamp(player.lastPublicSuccessAt)}` : ''}.</p>}
    {career.length > 0 && <>
      <h4 title={`Heroes with ${CAREER_MIN_GAMES}+ league games before this season; counts include every season`}>League · all seasons</h4>
      <HeroPages label={`${player.name} all seasons`} rows={career} perPage={3} className="dg-career" render={r => <HeroChip key={r.heroId} heroId={r.heroId} playerId={slot.id}
        caption={`${r.career} league · ${Math.round(100 * r.careerWins / r.career)}% won`} detail={r.careerLast ? `Last played ${monthYear(r.careerLast)}` : ''} />} />
    </>}
    {side === 'our' && canEdit && <details className="dg-pool-notes"><summary>Pool notes</summary>
      <p className="dg-muted">Confirm heroes not in the data, or hide ones that aren't real options. Pool notes carry into new plans for this workspace.</p>
      <Select aria-label={`Confirm comfort hero for ${player.name}`} styles={selectStyles} options={heroOptions} value={null} isDisabled={busy}
        placeholder="Confirm a comfort hero…" onChange={v => v && togglePool(v.value)} menuPlacement="auto" />
      <Select aria-label={`Hide hero for ${player.name}`} styles={selectStyles} options={heroOptions.filter(h => !pools.exclude.includes(h.value))} value={null} isDisabled={busy}
        placeholder="Hide a hero…" onChange={v => v && togglePool(v.value, true)} menuPlacement="auto" />
      <div className="dg-pool-toggles">
        {pools.include.map(id => <button key={`i${id}`} type="button" disabled={busy} onClick={() => togglePool(id)}>Unconfirm {data.heroes.find(h => h.id === id)?.name}</button>)}
        {pools.exclude.map(id => <button key={`e${id}`} type="button" disabled={busy} onClick={() => togglePool(id, true)}>Restore {data.heroes.find(h => h.id === id)?.name}</button>)}
      </div>
    </details>}
  </article>;
}

export default function ScoutReport({ side, focusHero }) {
  const { data, config } = useWorkspace();
  const [view, setView] = useState('overview');
  const profile = data.teamDraftProfiles?.[side], team = teamOf(data, config, side), other = teamOf(data, config, otherSide(side));
  return <div className="dg-scout">
    <header className="dg-scout-header">
      <div><h2>{team.name}</h2><p className="dg-muted">{profile?.games || 0} games with 3+ of these players this season and last · {profile?.previousDrafts?.length || 0} drafts on record</p></div>
      <nav className="dg-subtabs" aria-label={`${team.name} scouting views`}>
        {[['overview', 'Overview'], ['drafts', `Previous drafts · ${profile?.previousDrafts?.length || 0}`], ['playstyle', 'Playstyle']].map(([key, label]) =>
          <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}
      </nav>
    </header>
    {view === 'overview' && <>
      <div className="dg-roster">{config.lineups[side].map(slot => <PlayerCard key={slot.id} side={side} slot={slot} timing={pickTiming(profile?.positionPhases, slot.role)} />)}</div>
      <div className="dg-card-row">
        <PickPhases profile={profile?.positionPhases} lineup={config.lineups[side]} players={data.players}
          order={(side === 'our') === config.firstPick ? 'first' : 'second'} />
        <BanScouting scouting={profile?.banScouting} players={data.players} banningName={team.name} againstName={other.name} />
      </div>
      <HeroRates drafts={profile?.previousDrafts || []} teamName={team.name} />
    </>}
    {view === 'drafts' && <PreviousDrafts drafts={profile?.previousDrafts || []} players={data.players} focusHero={focusHero} />}
    {view === 'playstyle' && <Playstyle data={data} config={config} side={side} />}
  </div>;
}
