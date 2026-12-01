import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { normalizeGlobalHeroMeta, refreshGlobalHeroMeta } from '../config/globalHeroMeta.js';
import { globalMetaAt } from '../shared/draftGlobalMeta.js';

const payload = () => Array.from({ length: 60 }, (_, i) => ({ id: i + 1, pub_pick: 1000 + i, pub_win: 500, cm_enabled: true }));
test('global priors use public player selections only and reject incomplete or inconsistent counts', () => {
  const rows = payload(); rows[0].pro_pick = 9999999; rows[0].turbo_picks = 9999999;
  const heroes = normalizeGlobalHeroMeta(rows);
  const total = rows.reduce((n, r) => n + r.pub_pick, 0);
  assert.equal(heroes[1].pickShare, 1000 / total);
  assert.equal(heroes[1].winRate, .5);
  assert.ok(Math.abs(Object.values(heroes).reduce((n, r) => n + r.pickShare, 0) - 1) < 1e-10);
  assert.throws(() => normalizeGlobalHeroMeta(rows.slice(0, 3)));
  assert.throws(() => normalizeGlobalHeroMeta([...rows, rows[0]]));
  rows[0].pub_win = 1001; assert.throws(() => normalizeGlobalHeroMeta(rows));
});

test('collection is one bounded attempt per UTC day, retaining the last good snapshot on failure', async () => {
  const db = new Database(':memory:'); let calls = 0;
  const good = async () => { calls++; return { ok: true, json: async () => payload() }; };
  try {
    const now = new Date('2026-12-01T12:00:00Z');
    await refreshGlobalHeroMeta(db, { now, fetchImpl: good });
    await refreshGlobalHeroMeta(db, { now, fetchImpl: good });
    assert.equal(calls, 1);
    const bad = async () => { calls++; return { ok: false, status: 503 }; };
    await assert.rejects(refreshGlobalHeroMeta(db, { now: new Date('2026-12-02T12:00:00Z'), fetchImpl: bad }));
    await refreshGlobalHeroMeta(db, { now: new Date('2026-12-02T13:00:00Z'), fetchImpl: good });
    assert.equal(calls, 2);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM PublicHeroMetaSnapshots').get().n, 1);
    assert.equal(db.prepare('SELECT ErrorCode FROM PublicHeroMetaSync').get().ErrorCode, 'FETCH_FAILED');
    await refreshGlobalHeroMeta(db, { now: new Date('2026-12-03T12:00:00Z'), fetchImpl: good });
    assert.equal(calls, 3);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM PublicHeroMetaSnapshots').get().n, 2);
  } finally { db.close(); }
});

test('global snapshots cannot cross a future cutoff, stale window, or known new patch boundary', () => {
  const snapshot = { observedAt: '2026-12-01T12:00:00Z', heroes: normalizeGlobalHeroMeta(payload()) };
  assert.equal(globalMetaAt(snapshot, '2026-12-01T11:00:00Z').usable, false);
  assert.equal(globalMetaAt(snapshot, '2026-12-02T12:00:00Z').usable, true);
  assert.equal(globalMetaAt(snapshot, '2026-12-05T12:00:00Z').usable, false);
  assert.equal(globalMetaAt(snapshot, '2026-12-02T12:00:00Z', { startsAt: '2026-12-02T00:00:00Z' }).usable, false);
  assert.deepEqual(globalMetaAt(null, '2026-12-02T00:00:00Z').heroes, {});
});
