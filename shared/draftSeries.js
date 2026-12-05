// Groups a roster's previous drafts into series, from the league's curated series (SeriesMatch).
// A game without a recorded series stands alone.
const STAGES = { g: 'Group stage', p: 'Playoffs', t: 'Tiebreaker' };

export function stageLabel(stage) { return STAGES[String(stage || '').toLowerCase()] || null; }

// curated: Map(matchId -> { seriesId, stage }). Returns the drafts with { seriesKey, stage }.
export function attachSeries(drafts, curated = new Map()) {
  return drafts.map(draft => {
    const known = curated.get(draft.matchId);
    return { ...draft, seriesKey: known ? `s${known.seriesId}` : `m${draft.matchId}`, stage: known ? stageLabel(known.stage) : null };
  });
}

// Series newest first, games in the order played.
export function groupSeries(drafts) {
  const groups = new Map();
  for (const draft of drafts) {
    const key = draft.seriesKey || `m${draft.matchId}`;
    if (!groups.has(key)) groups.set(key, { key, stage: draft.stage || null, games: [] });
    groups.get(key).games.push(draft);
  }
  const time = d => Date.parse(d.date) || 0;
  return [...groups.values()].map(g => ({ ...g, games: g.games.sort((a, b) => time(a) - time(b) || a.matchId - b.matchId) }))
    .sort((a, b) => time(b.games.at(-1)) - time(a.games.at(-1)) || b.games.at(-1).matchId - a.games.at(-1).matchId);
}
