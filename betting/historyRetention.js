import { HISTORICAL_PRICING_VERSION } from './historicalPricing.js';

export const PRICING_RUNS_TO_RETAIN = 3;

// Tickets contain their accepted prices and rules. Settlement reads those and
// market definitions, not the historical model's full training/input payloads.
// Keep forecast identity/validation for every market, including settled markets.
export function planBettingHistory(db) {
  const forecasts = db.prepare(`SELECT f.ForecastId,f.SnapshotId,s.SeasonId,b.Status,f.ForecastKey
    FROM BettingForecasts f JOIN BettingInputSnapshots s USING(SnapshotId)
    LEFT JOIN BettingSeasons b ON b.SeasonId=s.SeasonId ORDER BY f.ForecastId DESC`).all();
  const rawForecasts = new Set(), counts = new Map();
  for (const f of forecasts) {
    if (['ended', 'legacy'].includes(f.Status) || f.ForecastKey === null) continue;
    const n = counts.get(f.SeasonId) || 0;
    if (n < PRICING_RUNS_TO_RETAIN) rawForecasts.add(f.ForecastId);
    counts.set(f.SeasonId, n + 1);
  }

  // Scheduling must still reuse the latest historical pricing for each setup,
  // even if recent league-only runs have displaced it from the three-run window.
  const cached = db.prepare(`SELECT f.ForecastId,s.SeasonId,json_extract(s.InputJson,'$.setup.SetupJson') SetupJson
    FROM BettingForecasts f JOIN BettingInputSnapshots s USING(SnapshotId)
    LEFT JOIN BettingSeasons b ON b.SeasonId=s.SeasonId
    WHERE COALESCE(b.Status,'') NOT IN ('ended','legacy') AND f.ForecastKey IS NOT NULL
      AND json_type(s.InputJson,'$.historyRetention') IS NULL
      AND (f.ModelVersion=? OR json_extract(s.InputJson,'$.inputs.historicalStatPricing.version')=?)
    ORDER BY f.ForecastId DESC`).all(HISTORICAL_PRICING_VERSION, HISTORICAL_PRICING_VERSION);
  const setups = new Set();
  for (const f of cached) {
    const key = JSON.stringify([f.SeasonId, f.SetupJson]);
    if (!setups.has(key)) rawForecasts.add(f.ForecastId);
    setups.add(key);
  }
  const keepForecasts = new Set([...rawForecasts, ...db.prepare('SELECT DISTINCT ForecastId FROM BettingMarkets').pluck().all()]);
  const keepSnapshots = new Set(), rawSnapshots = new Set();
  for (const f of forecasts) {
    if (keepForecasts.has(f.ForecastId)) keepSnapshots.add(f.SnapshotId);
    if (rawForecasts.has(f.ForecastId)) rawSnapshots.add(f.SnapshotId);
  }
  const snapshots = db.prepare('SELECT SnapshotId FROM BettingInputSnapshots').pluck().all();
  return { forecasts, snapshots, rawForecasts, rawSnapshots, keepForecasts, keepSnapshots };
}

export function bettingHistorySummary(plan) {
  return {
    forecastsToRemove: plan.forecasts.filter(f => !plan.keepForecasts.has(f.ForecastId)).length,
    snapshotsToRemove: plan.snapshots.filter(id => !plan.keepSnapshots.has(id)).length,
    forecastsRetained: plan.forecasts.filter(f => plan.keepForecasts.has(f.ForecastId)).length,
    metadataOnlyForecastsRetained: plan.forecasts.filter(f => plan.keepForecasts.has(f.ForecastId) && !plan.rawForecasts.has(f.ForecastId)).length,
    metadataOnlySnapshotsRetained: plan.snapshots.filter(id => plan.keepSnapshots.has(id) && !plan.rawSnapshots.has(id)).length,
    fullForecastsRetained: plan.rawForecasts.size,
    fullSnapshotsRetained: plan.rawSnapshots.size,
  };
}

// The same worker lock as pricing prevents a forecast from being removed while
// another job is about to publish markets against it. No web-request cleanup.
export function pruneBettingHistory(book, lockOwner, now = new Date()) {
  const db = book.db;
  return db.transaction(() => {
    if (!lockOwner || !db.prepare('SELECT 1 FROM BettingWorkerLock WHERE Id=1 AND Owner=?').get(lockOwner)) {
      throw new Error('Pricing history cleanup requires the betting worker lock');
    }
    const plan = planBettingHistory(db);
    const result = { forecastsRemoved: 0, snapshotsRemoved: 0, forecastsCompacted: 0, snapshotsCompacted: 0 };
    const removeForecast = db.prepare('DELETE FROM BettingForecasts WHERE ForecastId=?');
    const compactForecast = db.prepare(`UPDATE BettingForecasts SET ForecastJson=json_object(
      'historyRetention',json_object('version',1,'compactedAtUtc',?,'originalBytes',length(CAST(ForecastJson AS BLOB))))
      WHERE ForecastId=? AND json_type(ForecastJson,'$.historyRetention') IS NULL`);
    for (const f of plan.forecasts) {
      if (!plan.keepForecasts.has(f.ForecastId)) result.forecastsRemoved += removeForecast.run(f.ForecastId).changes;
      else if (!plan.rawForecasts.has(f.ForecastId)) result.forecastsCompacted += compactForecast.run(now.toISOString(), f.ForecastId).changes;
    }
    const removeSnapshot = db.prepare('DELETE FROM BettingInputSnapshots WHERE SnapshotId=?');
    const compactSnapshot = db.prepare(`UPDATE BettingInputSnapshots SET InputJson=json_object(
      'historyRetention',json_object('version',1,'compactedAtUtc',?,'originalBytes',length(CAST(InputJson AS BLOB))),
      'inputs',json_object('modelMode',json_extract(InputJson,'$.inputs.modelMode')))
      WHERE SnapshotId=? AND json_type(InputJson,'$.historyRetention') IS NULL`);
    for (const id of plan.snapshots) {
      if (!plan.keepSnapshots.has(id)) result.snapshotsRemoved += removeSnapshot.run(id).changes;
      else if (!plan.rawSnapshots.has(id)) result.snapshotsCompacted += compactSnapshot.run(now.toISOString(), id).changes;
    }
    return result;
  }).immediate();
}
