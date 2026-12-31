import './TeamStandIns.css';

export default function TeamStandIns({ count, roster, children }) {
  if (!count) return null;
  return <details className="team-stand-ins">
    <summary>{roster?.Source === 'signup' ? 'Stand-ins' : 'Other players'} ({count})</summary>
    {children}
  </details>;
}
