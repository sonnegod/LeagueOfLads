import './TeamStandIns.css';

export default function TeamStandIns({ count, children }) {
  if (!count) return null;
  return <details className="team-stand-ins">
    <summary>Stand-ins ({count})</summary>
    {children}
  </details>;
}
