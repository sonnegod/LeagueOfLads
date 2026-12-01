const percent = value => value === null || value === undefined ? '—' : `${(value * 100).toFixed(1)}%`;
const checks = [['assessment', 'Combined score'], ['lineup', 'Lineup results baseline'], ['draftOnly', 'Draft signals alone'],
  ['comfort', 'Specialization & practice'], ['heroes', 'Broader hero results'], ['matchups', 'Hero matchups'], ['pairs', 'Hero pairs']];
const metric = (summary, key) => summary?.[key] || summary?.signals?.[key];
function Result({ row }) {
  return row ? <><strong>{percent(row.accuracy)}</strong><small>{row.correct}/{row.decided} correct · {row.tied} tied</small></> : '—';
}

export default function DraftValidation({ evaluation, currentModel }) {
  if (!evaluation) return <section className="dg-panel"><h2>Historical score checks</h2><p className="dg-muted">The next analytics build will prepare the historical evaluation.</p></section>;
  const current = evaluation.modelVersion === currentModel;
  const overallGain = evaluation.overall.assessment.allGameCredit - evaluation.overall.lineup.allGameCredit;
  const recentGain = evaluation.recent.assessment.allGameCredit - evaluation.recent.lineup.allGameCredit;
  return <section className="dg-panel dg-validation">
    <div className="dg-controls"><h2>Historical score checks</h2><span className="dg-muted">{evaluation.counts.evaluated} games · {evaluation.status === 'limited' ? 'Limited sample' : 'League results only'}</span></div>
    <p className="dg-muted">For each completed lineup, did the score favor the eventual winner using only earlier days' results? Lineup results provide the comparison for whether draft signals add useful information.</p>
    <p className="dg-muted">This checks league results for final lineups. Public practice, curated positions, and composition are outside this evaluation.</p>
    {!current && <p className="dg-warning">This report uses an earlier model. Refresh analytics before comparing it with current scores.</p>}
    {current && evaluation.counts.evaluated > 0 && <p className="dg-muted">{overallGain > 0 && recentGain > 0
      ? 'The combined score leads the lineup baseline in both windows. The size and stability of that gain still need monitoring.'
      : 'The draft signals have not shown a consistent gain over lineup results across both windows yet.'}</p>}
    <div className="dg-table-wrap"><table><thead><tr><th>Signal</th><th>All evaluated games</th><th>Latest quarter of match days</th></tr></thead>
      <tbody>{checks.map(([key, label]) => <tr key={key}><th>{label}</th><td><Result row={metric(evaluation.overall, key)} /></td><td><Result row={metric(evaluation.recent, key)} /></td></tr>)}</tbody></table></div>
    <p className="dg-muted">Percentages are correct directions among non-tied scores, not predicted win chances. Direction uses scores before display rounding. Ties are shown separately; signals with very few decisions have limited coverage.</p>
    {evaluation.pickPrediction && <>
      <h3>Next-pick prediction</h3>
      <p className="dg-muted">{evaluation.pickPrediction.overall.games} games with complete recorded draft order. Every pick is predicted before it is revealed; all eligible actions remain in the denominator.</p>
      <div className="dg-table-wrap"><table><thead><tr><th>Method</th><th>Top 3</th><th>Top 5</th><th>Actions</th></tr></thead><tbody>
        {[['model', 'Roster & draft phase'], ['frequency', 'Most-played roster heroes']].map(([key, label]) => {
          const row = evaluation.pickPrediction.overall[key];
          return <tr key={key}><th>{label}</th><td>{percent(row.top3Rate)}</td><td>{percent(row.top5Rate)}</td><td>{row.actions}</td></tr>;
        })}
      </tbody></table></div>
      <p className="dg-muted">Latest quarter of match days: top 5 {percent(evaluation.pickPrediction.recent.model.top5Rate)} for the model versus {percent(evaluation.pickPrediction.recent.frequency.top5Rate)} for roster frequency ({evaluation.pickPrediction.recent.model.actions} actions).</p>
      {evaluation.pickPrediction.overall.withGlobal.actions > 0 ? <p className="dg-muted">Paired public/global comparison over {evaluation.pickPrediction.overall.withGlobal.actions} actions: top 5 with global baseline {percent(evaluation.pickPrediction.overall.withGlobal.top5Rate)}, without {percent(evaluation.pickPrediction.overall.withoutGlobal.top5Rate)}.</p>
        : <p className="dg-muted">The global comparison is collecting dated snapshots. No eligible historical comparison is available yet; today's global rates are excluded from older drafts.</p>}
      <p className="dg-muted">This is a pick-choice test, separate from the winner test above. Public/global inputs enter the paired test only when they were recorded before the game day. Historical numbered positions are unknown.</p>
    </>}
    <details><summary>Coverage & method</summary>
      <p className="dg-muted">Prepared {new Date(evaluation.asOf).toLocaleString()}. This validation snapshot is separate from the selected draft's data cutoff.</p>
      <div className="dg-chips"><span>{evaluation.counts.incomplete} incomplete lineups excluded</span><span>{evaluation.counts.warmupSkipped} games before the {evaluation.minimumHistory}-game warm-up</span>
        {evaluation.counts.capped > 0 && <span>{evaluation.counts.capped} older eligible games outside the evaluation window</span>}</div>
      <p className="dg-muted">All-game comparison gives tied scores half credit, preventing a signal from looking better just by declining difficult games: combined {percent(evaluation.overall.assessment.allGameCredit)}, lineup baseline {percent(evaluation.overall.lineup.allGameCredit)}.</p>
      <ul>{evaluation.limitations.map(text => <li key={text}>{text}</li>)}</ul>
      <div className="dg-table-wrap"><table><thead><tr><th>Patch</th><th>Games</th><th>Combined</th><th>Lineup baseline</th></tr></thead><tbody>{Object.entries(evaluation.byPatch).slice(-8).map(([patch, row]) => <tr key={patch}><th>{patch}</th><td>{row.games}</td><td>{percent(row.assessment.accuracy)}</td><td>{percent(row.lineup.accuracy)}</td></tr>)}</tbody></table></div>
    </details>
  </section>;
}
