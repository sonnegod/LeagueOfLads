// src/components/Sidebar.jsx
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import InhouseQueueBadge from './InhouseQueueBadge';
import './Sidebar.css';
import {useInhouseActivity} from '../context/inhouseActivity';
import {isInhousePublic} from '../../../shared/inhouseAvailability.js';

export default function Sidebar({ open, onClose }) {
  const { user } = useAuth();
  const inhouses=useInhouseActivity();
  const { pathname } = useLocation();
  const navClassName = ({ isActive }) => `sidebar-link${isActive ? ' is-active' : ''}`;

  return (
    <aside className={`sidebar ${open ? 'sidebar-open' : ''}`}>
      <nav className="sidebar-nav" id="primary-navigation" aria-label="Primary navigation">
        <span className="sidebar-section-label">Explore</span>
        <NavLink to="/" end className={navClassName} onClick={onClose}>Home</NavLink>
        {user && <NavLink to="/dashboard" className={navClassName} onClick={onClose}>Dashboard</NavLink>}

        <NavLink to="/recents" className={({ isActive }) => navClassName({ isActive: isActive || pathname === '/recentMatches' })} onClick={onClose}>Recents</NavLink>
        <NavLink to="/team" className={navClassName} onClick={onClose}>Teams</NavLink>
        <NavLink to="/player" className={navClassName} onClick={onClose}>Players</NavLink>
        {/*<Link to="/match">Matches</Link> removing for performance issues*/}
        <NavLink to="/league" className={navClassName} onClick={onClose}>Leagues</NavLink>
        <NavLink to="/h2h" className={navClassName} onClick={onClose}>Head to Head</NavLink>
        {(inhouses?.availability?.canManage||inhouses?.availability?.activeGameId||isInhousePublic(inhouses?.availability?.availability)||user?.isAdmin&&inhouses?.availability?.availability==='admin_testing')&& <div className="sidebar-inhouses"><NavLink to="/inhouses" className={navClassName} onClick={onClose}>Inhouses</NavLink>
          {inhouses?.availability?.canAccess && <InhouseQueueBadge />}</div>}
        <NavLink to="/hero" className={navClassName} onClick={onClose}>Heroes</NavLink>
        <NavLink to="/awards" className={navClassName} onClick={onClose}>Awards</NavLink>
        <NavLink to="/rules" className={navClassName} onClick={onClose}>Rules</NavLink>

        <NavLink to="/betting" className={({isActive})=>navClassName({isActive:isActive||pathname.startsWith('/bet/matchup/')})} onClick={onClose}>Betting</NavLink>

        {user && <span className="sidebar-section-label sidebar-account-label">Account</span>}
        {user && <NavLink to="/request" className={navClassName} onClick={onClose}>Request</NavLink>}
        {/* Show admin button only if user is admin */}
        {user?.canDraftGod && <NavLink to="/draft-lab" className={navClassName} onClick={onClose}>Draft Lab</NavLink>}
        {user?.isAdmin && <NavLink to="/admin" className={navClassName} onClick={onClose}>Admin Portal</NavLink>}
        {user?.isSiteManager && <NavLink to="/site-management" className={navClassName} onClick={onClose}>Site Management</NavLink>}

      </nav>
    </aside>
  );
}
