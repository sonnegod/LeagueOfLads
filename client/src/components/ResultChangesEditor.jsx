import { useEffect, useState } from 'react';
import GroupHeadToHeadEditor from './GroupHeadToHeadEditor';

export default function ResultChangesEditor({ refreshKey, onResultsUpdated }) {
  const [catalog, setCatalog] = useState(null), [view, setView] = useState('groups'), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/admin/tiebreakerMatrices', { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load result editor options.');
        if (!controller.signal.aborted) { setCatalog(data); setError(''); }
      }).catch(problem => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, [refreshKey]);
  const available = Boolean(catalog?.enabled && catalog.pools?.length);
  const tiebreakers = available && view === 'tiebreakers';
  return <div className="result-changes-editor">
    <nav className="ui-tabs" aria-label="Result stages">
      <button type="button" className="ui-tab" aria-pressed={!tiebreakers} onClick={() => setView('groups')}>Group</button>
      {available && <button type="button" className="ui-tab" aria-pressed={tiebreakers} onClick={() => setView('tiebreakers')}>Tiebreakers</button>}
    </nav>
    {error && <p role="alert">{error}</p>}
    <GroupHeadToHeadEditor key={tiebreakers ? 'tiebreakers' : 'groups'} refreshKey={refreshKey}
      tiebreakerPools={tiebreakers ? catalog.pools : null} onResultsUpdated={onResultsUpdated} />
  </div>;
}
