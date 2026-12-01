import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { BettingStore } from '../betting/store.js';
import { planBettingHistory, bettingHistorySummary, pruneBettingHistory } from '../betting/historyRetention.js';
import { readCachedHistoricalPricing } from '../betting/cachedPricing.js';
import { HISTORICAL_PRICING_VERSION, historicalSourceFingerprint } from '../betting/historicalPricing.js';
import { engineFixture } from './helpers/bettingFixture.js';
import { runBetting } from '../betting/engine.js';

const now = new Date('2026-12-01T12:00:00.000Z');
const setup = { SetupJson: '{"teams":[1,2]}' };
function fixture() {
  const db = new Database(':memory:'), league = new Database(':memory:');
  const book = new BettingStore(db, { now: () => now, env: {} });
  book.registerSeason({ SeasonId: 1, LeagueName: 'Current', Status: 'active' });
  book.registerSeason({ SeasonId: 2, LeagueName: 'Previous', Status: 'ended' });
  function forecast(id, { seasonId = 1, historical = false, statHistory = false, draft = false, setupJson = setup.SetupJson, snapshotId = id } = {}) {
    const inputs = { modelMode: historical ? 'historical_roster' : 'roster', noise: 'repeatable history '.repeat(1000),
      metricHistory: [{ PlayerId: 50, GPM: 500 }], preseasonTeamPriors: { 1: .5 } };
    const history = { version: HISTORICAL_PRICING_VERSION, sourceFingerprint: historicalSourceFingerprint(league) };
    if (historical) inputs.historicalPricing = history;
    if (statHistory) { inputs.historicalStatPricing = history; inputs.historicalStatValidation = { validated: true, statOnly: true }; }
    const at = new Date(now.getTime() - (100 - id) * 60000).toISOString();
    db.prepare('INSERT OR IGNORE INTO BettingInputSnapshots VALUES (?,?,1,?,?,?,?)')
      .run(snapshotId, seasonId, at, `input-${snapshotId}`, JSON.stringify({ inputs, setup: { SetupJson: setupJson } }), at);
    db.prepare('INSERT INTO BettingForecasts VALUES (?,?,?,?,?,?,?,?)')
      .run(id, snapshotId, historical ? HISTORICAL_PRICING_VERSION : 'league-roster', id,
        JSON.stringify({ validated: true }), JSON.stringify({ markets: [], noise: 'forecast detail '.repeat(1000) }), at, draft ? null : `forecast-${id}`);
  }
  function market(forecastId, seasonId = 1) {
    return book.publish({ seasonId, eventId: forecastId, eventRevision: 1, stage: 'regular', bestOf: 2,
      type: 'series_winner', title: 'Series' }, [{ key: 'team1', label: 'A', probability: .5 }, { key: 'team2', label: 'B', probability: .5 }],
    forecastId, '2026-12-02T12:00:00.000Z');
  }
  const tables = ['BettingWallets', 'BettingLedger', 'BettingTickets', 'BettingTicketLegs', 'BettingMarkets', 'BettingSelections', 'BettingQuoteHistory', 'BettingMarketSettlements'];
  const financialState = () => Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM ${table}`).all()]));
  return { db, league, book, forecast, market, financialState,
    prune() { const owner = book.acquireLock(); try { return pruneBettingHistory(book, owner, now); } finally { db.prepare('DELETE FROM BettingWorkerLock WHERE Owner=?').run(owner); } },
    close() { db.close(); league.close(); } };
}

test('cleanup keeps the latest three completed runs, compacts market references, and preserves all financial history', () => {
  const f = fixture(); try {
    for (let id = 1; id <= 10; id++) f.forecast(id);
    f.forecast(11, { draft: true });
    const market = f.market(1);
    const selection = f.db.prepare('SELECT s.SelectionId,m.QuoteVersion FROM BettingSelections s JOIN BettingMarkets m USING(MarketId) WHERE MarketId=? LIMIT 1').get(market);
    const accepted = f.book.accept('99', { seasonId: 1, stake: 100, requestKey: 'retained-history-ticket', legs: [{ selectionId: selection.SelectionId, quoteVersion: selection.QuoteVersion }] });
    const before = f.financialState();
    const plan = planBettingHistory(f.db);
    assert.deepEqual([...plan.rawForecasts], [10, 9, 8]);
    assert.equal(bettingHistorySummary(plan).forecastsToRemove, 7);
    assert.deepEqual(f.financialState(), before, 'Planning is read-only');
    const result = f.prune();
    assert.equal(result.forecastsRemoved, 7);
    assert.equal(result.snapshotsRemoved, 7);
    assert.equal(result.forecastsCompacted, 1);
    assert.equal(result.snapshotsCompacted, 1);
    assert.deepEqual(f.financialState(), before);
    assert.equal(f.db.prepare('SELECT ValidationJson FROM BettingForecasts WHERE ForecastId=1').get().ValidationJson, '{"validated":true}');
    assert.equal(JSON.parse(f.db.prepare('SELECT InputJson FROM BettingInputSnapshots WHERE SnapshotId=1').get().InputJson).historyRetention.version, 1);
    assert.equal(JSON.parse(f.db.prepare('SELECT InputJson FROM BettingInputSnapshots WHERE SnapshotId=10').get().InputJson).inputs.noise.length, 19000);
    assert.deepEqual(f.prune(), { forecastsRemoved: 0, snapshotsRemoved: 0, forecastsCompacted: 0, snapshotsCompacted: 0 });
    f.book.settle(market, { team1: { result: 'won' }, team2: { result: 'lost' } }, { matchIds: [123] });
    assert.equal(f.db.prepare('SELECT Status FROM BettingTickets WHERE TicketId=?').get(accepted.ticketId).Status, 'won');
    f.book.settle(market, { team1: { result: 'lost' }, team2: { result: 'won' } }, { corrected: true });
    assert.equal(f.db.prepare('SELECT Status FROM BettingTickets WHERE TicketId=?').get(accepted.ticketId).Status, 'lost');
  } finally { f.close(); }
});

test('cached historical inputs survive newer pricing runs for both historical model paths and each setup', () => {
  const f = fixture(); try {
    f.forecast(1, { historical: true });
    f.forecast(2, { statHistory: true, setupJson: '{"teams":[3,4]}' });
    for (let id = 3; id <= 10; id++) f.forecast(id);
    const before = readCachedHistoricalPricing(f.book, f.league, 1, setup);
    const other = { SetupJson: '{"teams":[3,4]}' };
    const beforeStats = readCachedHistoricalPricing(f.book, f.league, 1, other);
    assert.ok(before?.validation.validated); assert.ok(beforeStats?.validation.statOnly);
    f.prune();
    assert.deepEqual(readCachedHistoricalPricing(f.book, f.league, 1, setup), before);
    assert.deepEqual(readCachedHistoricalPricing(f.book, f.league, 1, other), beforeStats);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM BettingForecasts').get().n, 5);
  } finally { f.close(); }
});

test('ended seasons keep tickets and compact market metadata without retaining full pricing runs', () => {
  const f = fixture(); try {
    for (let id = 1; id <= 6; id++) f.forecast(id, { seasonId: 2, historical: true });
    const market = f.market(1, 2);
    const selection = f.db.prepare('SELECT s.SelectionId,m.QuoteVersion FROM BettingSelections s JOIN BettingMarkets m USING(MarketId) WHERE MarketId=? LIMIT 1').get(market);
    f.book.accept('99', { seasonId: 2, stake: 100, requestKey: 'previous-season-ticket', legs: [{ selectionId: selection.SelectionId, quoteVersion: selection.QuoteVersion }] });
    f.book.settle(market, { team1: { result: 'won' }, team2: { result: 'lost' } }, { matchIds: [123] });
    const before = f.financialState();
    f.prune();
    assert.deepEqual(f.financialState(), before);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM BettingForecasts').get().n, 1);
    assert.ok(f.db.prepare('SELECT length(InputJson) n FROM BettingInputSnapshots').get().n < 250);
    assert.equal(readCachedHistoricalPricing(f.book, f.league, 2, setup), null);
  } finally { f.close(); }
});

test('shared snapshots remain complete when a recent forecast still uses them, and orphan snapshots are removed', () => {
  const f = fixture(); try {
    f.forecast(1);
    f.market(1);
    f.forecast(2, { snapshotId: 1 });
    f.db.exec("INSERT INTO BettingInputSnapshots VALUES (99,1,1,'now','orphan','{}','now')");
    f.prune();
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM BettingInputSnapshots').get().n, 1);
    assert.ok(JSON.parse(f.db.prepare('SELECT InputJson FROM BettingInputSnapshots').get().InputJson).inputs.noise);
  } finally { f.close(); }
});

test('cleanup requires ownership of the pricing worker lock and rolls back if a payload is invalid', () => {
  const f = fixture(); try {
    for (let id = 1; id <= 5; id++) f.forecast(id);
    f.market(1);
    assert.throws(() => pruneBettingHistory(f.book, 'not-the-owner'), /worker lock/);
    f.db.exec("UPDATE BettingForecasts SET ForecastJson='not-json' WHERE ForecastId=1");
    const before = f.db.prepare('SELECT * FROM BettingForecasts').all();
    assert.throws(() => f.prune(), /malformed JSON/);
    assert.deepEqual(f.db.prepare('SELECT * FROM BettingForecasts').all(), before);
  } finally { f.close(); }
});

test('new forecast settings restore identical compacted inputs before reusing their snapshot', () => {
  const f = engineFixture(); try {
    const at = new Date('2026-10-13T12:00:00.000Z');
    runBetting({ ...f, now: at, simulations: 500 });
    const snapshot = f.betting.prepare('SELECT SnapshotId,InputJson FROM BettingInputSnapshots WHERE SeasonId=1 ORDER BY SnapshotId DESC LIMIT 1').get();
    assert.ok(snapshot);
    f.betting.prepare('UPDATE BettingInputSnapshots SET InputJson=? WHERE SnapshotId=?')
      .run('{"historyRetention":{"version":1}}', snapshot.SnapshotId);
    const result = runBetting({ ...f, now: at, simulations: 501 });
    assert.equal(result.issues.includes('pricing_history_cleanup_failed'), false);
    assert.equal(f.betting.prepare('SELECT InputJson FROM BettingInputSnapshots WHERE SnapshotId=?').get(snapshot.SnapshotId).InputJson, snapshot.InputJson);
    assert.equal(f.betting.prepare('SELECT COUNT(*) n FROM BettingForecasts WHERE SnapshotId=?').get(snapshot.SnapshotId).n, 2);
  } finally { f.betting.close(); f.league.close(); f.analytics.close(); }
});
