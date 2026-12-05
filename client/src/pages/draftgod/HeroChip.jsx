import HeroDisplay from '../../components/HeroDisplay';
import { useWorkspace } from './workspace';

// Any hero on the page: click for the hero menu (plan sections, details, draft actions), drag into the plan.
// Variants: "card" shows the name and counts; "icon" is a compact square; "tile" is a wide portrait strip.
export default function HeroChip({ heroId, playerId = null, caption = '', detail = '', variant = 'card', status = '', label = '', className = '', fromPlan = false }) {
  const { names, portraits, openMenu, dragProps, plannedIds, menuHeroId } = useWorkspace();
  const name = names.get(heroId) || `Hero ${heroId}`;
  const planned = plannedIds.has(heroId);
  const title = [name, label, caption, detail].filter(Boolean).join(' · ');
  return <button type="button" data-hero-id={heroId} {...dragProps(heroId, playerId, fromPlan)}
    className={`dg-chip dg-chip-${variant}${planned ? ' dg-chip-planned' : ''}${status ? ` dg-chip-${status}` : ''} ${className}`}
    aria-haspopup="menu" aria-expanded={menuHeroId === heroId} title={title} aria-label={title}
    onClick={event => openMenu(event.currentTarget, heroId, playerId)}>
    {variant === 'tile'
      ? <img src={portraits.get(heroId) || `/heroes/icons/${heroId}.png`} alt="" loading="lazy"
        onError={event => { const fallback = `/heroes/icons/${heroId}.png`; if (event.currentTarget.getAttribute('src') !== fallback) event.currentTarget.src = fallback; }} />
      : <HeroDisplay heroId={heroId} heroName={name} iconSize={variant === 'icon' ? 30 : 28} showName={false} link={false} />}
    {variant === 'card' && <span className="dg-chip-text"><strong>{name}</strong>{caption && <small>{caption}</small>}{detail && <small className="dg-chip-detail">{detail}</small>}</span>}
    {variant === 'tile' && label && <small className="dg-chip-tag">{label}</small>}
  </button>;
}

