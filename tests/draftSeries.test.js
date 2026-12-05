import test from 'node:test';
import assert from 'node:assert/strict';
import { attachSeries, groupSeries } from '../shared/draftSeries.js';

test('previous drafts group by league series: newest series first, games in the order played, unrecorded games alone', () => {
  const drafts = [
    { matchId: 4, date: '2026-11-28T20:00:00Z', won: true },
    { matchId: 3, date: '2026-11-28T19:00:00Z', won: false },
    { matchId: 2, date: '2026-11-20T19:00:00Z', won: true },
    { matchId: 1, date: '2026-11-13T19:00:00Z', won: true },
  ];
  const curated = new Map([[3, { seriesId: 9, stage: 'p' }], [4, { seriesId: 9, stage: 'p' }], [2, { seriesId: 7, stage: 'g' }]]);
  const series = groupSeries(attachSeries(drafts, curated));
  assert.deepEqual(series.map(s => s.games.map(g => g.matchId)), [[3, 4], [2], [1]]);
  assert.deepEqual(series.map(s => s.stage), ['Playoffs', 'Group stage', null]);
  assert.deepEqual(drafts.map(d => d.seriesKey), [undefined, undefined, undefined, undefined], 'Input rows are not mutated');
});

test('roster draft history keeps this season and the one before, nothing older or later', async () => {
  const { recentLeagueHistory } = await import('../config/draftGodStore.js');
  const history = { meta: {}, raw: [18664, 19264, 19817, 20285, 20285, 99999].map((leagueId, id) => ({ id, leagueId })) };
  const scoped = recentLeagueHistory(history, 20285);
  assert.deepEqual(scoped.raw.map(m => m.leagueId), [19817, 20285, 20285]);
  assert.equal(scoped.currentLeague, 20285);
  assert.equal(history.raw.length, 6, 'The full history is left as it was');
});
