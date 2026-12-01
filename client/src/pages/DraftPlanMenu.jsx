import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import HeroDisplay from '../components/HeroDisplay';
import { DRAFT_PLAN_SECTIONS } from '../../../shared/draftPlan.js';

export default function DraftPlanMenu({ heroId, heroName, currentSection, anchor, onChoose, onRemove, onClose }) {
  const menu = useRef(null), [position, setPosition] = useState({ left: 8, top: 8, visibility: 'hidden' });
  useLayoutEffect(() => {
    const reposition = event => {
      if (event && menu.current?.contains(event.target)) return;
      const bounds = anchor.getBoundingClientRect(), height = menu.current.offsetHeight, width = menu.current.offsetWidth;
      setPosition({ left: Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(bounds.bottom + 5, window.innerHeight - height - 8)), visibility: 'visible' });
    };
    reposition();
    document.addEventListener('scroll', reposition, true); window.addEventListener('resize', reposition);
    const focus = requestAnimationFrame(() => menu.current?.querySelector('[role=menuitem]')?.focus({ preventScroll: true }));
    return () => { cancelAnimationFrame(focus); document.removeEventListener('scroll', reposition, true); window.removeEventListener('resize', reposition); };
  }, [anchor]);
  useEffect(() => {
    const dismiss = event => { if (!menu.current?.contains(event.target) && !anchor.contains(event.target)) onClose(); };
    const escape = event => { if (event.key === 'Escape') { event.preventDefault(); onClose(); anchor.focus?.(); } };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [anchor, onClose]);
  function keyboard(event) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); const buttons = [...menu.current.querySelectorAll('[role=menuitem]')], at = buttons.indexOf(document.activeElement);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[index]?.focus();
  }
  return createPortal(<div className="dg-plan-menu" ref={menu} style={position} role="menu" aria-label={`Section for ${heroName}`} onKeyDown={keyboard}>
    <div className="dg-plan-menu-heading"><HeroDisplay heroId={heroId} heroName={heroName} iconSize={25} link={false} /></div>
    {Object.entries(DRAFT_PLAN_SECTIONS).map(([section, label]) => <button type="button" role="menuitem" key={section} onClick={() => onChoose(section)}>
      <span className={`dg-section-dot dg-section-${section.split('-')[0]}`} /><span>{label}</span>{currentSection === section && <Check size={13} />}
    </button>)}
    {currentSection && <button type="button" role="menuitem" className="dg-plan-menu-remove" onClick={onRemove}><X size={14} />Remove from plan</button>}
  </div>, document.body);
}
