import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { Search, X } from 'lucide-react';
import './Navbar.css';
import steamLogin from '../assets/steamLogin.png';
import logo from '../assets/League_of_lads_logo.png';
import UpcomingGamesTicker from './UpcomingGamesTicker';
import useLiveResource from '../hooks/useLiveResource';
import {useLiveMatches} from '../context/liveMatches';



export default function Navbar({ mobileNavOpen, onMenuToggle, upcomingGames = [] }) {
  const { user, logout } = useAuth();
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButton = useRef(null);
  const live=useLiveMatches();
  const {data:liveCount}=useLiveResource('/api/liveMatches/count',5000,!live.active);
  const liveMatchCount=live.active?(live.data?.matches?.length??(Number(liveCount?.count)||0)):(Number(liveCount?.count)||0);

  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const dropdownRef = useRef(null);
  const navigate = useNavigate();


  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);


  function handleLogout() {
    setLoggingOut(true);
    setLogoutError('');
    logout().then(() => {
    setDropdownOpen(false);
    navigate('/');
  }).catch(error => setLogoutError(error.message)).finally(() => setLoggingOut(false));
}

  function closeSearch() {
    setSearchOpen(false);
    setQuery("");
    searchButton.current?.focus();
  }

  const handleSearch = (e) => {
    e.preventDefault();
    if (!searchOpen) {
      setSearchOpen(true);
      return;
    }
    if (!query.trim()) return;
    navigate(`/search?q=${encodeURIComponent(query.trim())}`);
    closeSearch();
  };

  return (
    <nav className="navbar">
      <div className="navbar-content">
        <div className="navbar-left">
          <button
            type="button"
            className="navbar-menu-button"
            aria-label={mobileNavOpen ? 'Close navigation' : 'Open navigation'}
            aria-expanded={mobileNavOpen}
            aria-controls="primary-navigation"
            onClick={onMenuToggle}
          >
            <span aria-hidden="true">{mobileNavOpen ? '\u00d7' : '\u2630'}</span>
          </button>
          <img src={logo} alt="League of Lads Logo" className="navbar-logo" />
          <div className="navbar-title"><Link to="/">League Of Lads</Link></div>
        </div>
        
        <div className="navbar-tools">
          <form role="search" className={`navbar-search${searchOpen ? ' is-open' : ''}`} onSubmit={handleSearch}
            onKeyDown={event => { if (event.key === 'Escape' && searchOpen) closeSearch(); }}>
            <button ref={searchButton} type="submit" className="navbar-search-button" aria-expanded={searchOpen}
              aria-label={searchOpen ? 'Submit search' : 'Open search'} title="Search">
              <Search size={20} aria-hidden="true" />
            </button>
            {searchOpen && <>
              <input autoFocus type="text" enterKeyHint="search" className="search-input" aria-label="Search League of Lads"
                placeholder="Search..." value={query} onChange={event => setQuery(event.target.value)} />
              <button type="button" className="navbar-search-close" onClick={closeSearch} aria-label="Close search" title="Close search">
                <X size={16} aria-hidden="true" />
              </button>
            </>}
          </form>
          <a className="navbar-discord" href="https://discord.gg/Ua6Raevr6u" target="_blank" rel="noopener noreferrer"
            aria-label="Join our Discord" title="Join our Discord">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M20.3 4.4a19 19 0 0 0-4.8-1.5l-.6 1.25a18 18 0 0 0-5.8 0L8.5 2.9a19 19 0 0 0-4.8 1.5C.7 8.9-.15 13.2.3 17.5a19 19 0 0 0 5.9 3l1.2-1.95a12 12 0 0 1-1.95-.95l.5-.4a14.5 14.5 0 0 0 12.1 0l.5.4a12 12 0 0 1-1.95.95l1.2 1.95a19 19 0 0 0 5.9-3c.45-4.3-.4-8.6-3.4-13.1ZM8.1 14.9a2.15 2.4 0 1 1 0-4.8 2.15 2.4 0 1 1 0 4.8Zm7.8 0a2.15 2.4 0 1 1 0-4.8 2.15 2.4 0 1 1 0 4.8Z" />
            </svg>
          </a>
        </div>

        <UpcomingGamesTicker games={upcomingGames} />

        <div className="navbar-right" ref={dropdownRef}>
          <NavLink to="/live" className={({ isActive }) => `live-match-button${isActive ? ' is-active' : ''}`}>
            <span className="live-match-label">Live Matches</span>
            {liveMatchCount > 0 && <span className="live-match-badge">{liveMatchCount}</span>}
          </NavLink>

          {!user ? (
            <a href="/api/auth/steam" className="steam-login-button">
              <img src={steamLogin} alt="Steam Login" className="steam-icon" />
            </a>
          ) : (
            <>
              <button type="button" className="user-info" aria-expanded={dropdownOpen}
                aria-haspopup="true" onClick={() => setDropdownOpen(!dropdownOpen)}>
                <img src={user.avatar} alt="avatar" className="avatar" />
                <span className="user-name">{user.personaname}</span>
                <span className={`dropdown-arrow ${dropdownOpen ? 'up' : ''}`}>&#9662;</span>
              </button>
              {dropdownOpen && (
                <div className="dropdown-menu">
                  <button type="button" onClick={() => { setDropdownOpen(false); navigate('/dashboard'); }}>Dashboard</button>
                  <button type="button" disabled={loggingOut} onClick={handleLogout}>{loggingOut ? 'Signing out…' : 'Logout'}</button>
                  {logoutError && <p role="alert" className="navbar-logout-error">{logoutError}</p>}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </nav>
  );
}
