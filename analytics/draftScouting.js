import Database from 'better-sqlite3';
import { deflateSync, inflateSync } from 'node:zlib';
import { analyticsPaths, ANALYTICS_DEFAULTS } from './config.js';
import { readDraftMeta } from '../config/draftMeta.js';
import { readDraftMatches, summarizeDraftHistory } from '../config/draftHistory.js';
import { META_MODES, metaWeight, patchAt } from '../shared/metaPolicy.js';
import { heroEvidenceStrength } from '../shared/draftEvidence.js';
import { createHash } from 'node:crypto';
import { evaluateDraftHistory, DRAFT_EVALUATION_VERSION } from './draftEvaluation.js';
import { MODEL_VERSION } from '../shared/draftModel.js';
import { globalMetaAt } from '../shared/draftGlobalMeta.js';
import { DRAFT_TENDENCY_VERSION } from '../shared/draftTendencies.js';

export const DRAFT_SCOUTING_VERSION = 1;
const day = 86400000;
const pack = value => deflateSync(JSON.stringify(value));
const unpack = value => JSON.parse(inflateSync(value).toString());
const hasTable = (db, table) => Boolean(db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
const unavailable = () => Object.assign(new Error('Draft scouting is awaiting an analytics refresh. Run npm run analytics:build.'), { status: 503 });
const signature = meta => JSON.stringify([meta.policy, meta.patches, meta.overrides]);
const atCutoff = (meta, asOf) => {
  const patches = meta.patches.filter(p => p.startsAt <= asOf);
  return { ...meta, asOf, patches, current: patchAt(patches, asOf),
    overrides: Object.fromEntries(Object.entries(meta.overrides).filter(([key]) => patches.some(p => key.startsWith(`${p.key}:`)))) };
};

function publicBaselines(db, runId, asOf) {
  const from = new Date(Date.parse(asOf) - ANALYTICS_DEFAULTS.publicLookbackDays * day).toISOString();
  return new Map(db.prepare(`SELECT HeroId, COUNT(*) games, SUM(Won) wins FROM DraftScoutingPublicMatches
    WHERE RunId=? AND PlayedAt>=? AND PlayedAt<? GROUP BY HeroId`).all(runId, from, asOf)
    .map(r => [r.HeroId, (r.wins + 6) / (r.games + 12)]));
}

function publicHeroes(rows, meta, mode, baselines) {
  const heroes = new Map();
  for (const row of rows) {
    const hero = heroes.get(row.HeroId) || { id: row.HeroId, games: 0, wins: 0,
      weightedGames: 0, weightedWins: 0, practiceGames: 0, recentPracticeGames: 0, recentGames: 0, baseline: baselines.get(row.HeroId) || .5 };
    const transfer = metaWeight(meta, { date: row.PlayedAt, heroes: [row.HeroId], mode });
    const decay = 2 ** (-(Date.parse(meta.asOf) - Date.parse(row.PlayedAt)) / (14 * day)) * transfer.outcome;
    hero.games++; hero.wins += row.Won; hero.weightedGames += decay; hero.weightedWins += decay * row.Won;
    hero.practiceGames += transfer.practice;
    if (Date.parse(meta.asOf) - Date.parse(row.PlayedAt) <= 14 * day) { hero.recentPracticeGames += transfer.practice; hero.recentGames++; }
    if (!hero.lastPlayedAt || row.PlayedAt > hero.lastPlayedAt) hero.lastPlayedAt = row.PlayedAt;
    heroes.set(row.HeroId, hero);
  }
  return [...heroes.values()].map(hero => ({ ...hero, evidence: heroEvidenceStrength({}, hero, { publicFresh: true }) })).sort((a, b) => b.games - a.games);
}

function globalSnapshot(db, runId, asOf, meta) {
  if (!hasTable(db, 'DraftScoutingGlobalMeta')) return globalMetaAt(null, asOf);
  const row = db.prepare('SELECT * FROM DraftScoutingGlobalMeta WHERE RunId=? AND ObservedAtUtc<=? ORDER BY ObservedAtUtc DESC LIMIT 1').get(runId, asOf);
  return globalMetaAt(row ? { observedAt: row.ObservedAtUtc, heroes: JSON.parse(row.HeroesJson) } : null, asOf, meta.current);
}

function publishedMatches(db, runId, leagueId, asOf) {
  return db.prepare(`SELECT DataJson FROM DraftScoutingMatches WHERE RunId=? AND LeagueId<=?
    AND datetime(PlayedAt)>=datetime(?,'-5 years')
    AND CASE WHEN length(PlayedAt)<=10 THEN substr(PlayedAt,1,10)<substr(?,1,10) ELSE datetime(PlayedAt)<datetime(?) END
    AND (StartAt IS NULL OR datetime(StartAt)<datetime(?)) ORDER BY datetime(PlayedAt),MatchId`)
    .all(runId, leagueId, asOf, asOf, asOf, asOf).map(r => JSON.parse(r.DataJson));
}

// Called inside the Analytics source snapshot and publication transaction. The
// wider scouting history is separate from betting's signup-era eligibility.
export function buildDraftScouting({ analytics, league, publicDb, runId, now }) {
  if (!['PickInfo', 'DraftGodPatches', 'DraftGodMatchTelemetry'].every(table => hasTable(league, table))) return false;
  const asOf = now.toISOString();
  const meta = readDraftMeta(league, asOf);
  const ceiling = league.prepare('SELECT COALESCE(MAX(LeagueId),0) id FROM MatchLeague').get().id;
  const records = readDraftMatches(league, ceiling, asOf, { allDates: true });
  const publicAvailable = hasTable(publicDb, 'PublicMatchPlayer');
  const latest = publicAvailable ? publicDb.prepare('SELECT MAX(DateCreated) latest FROM PublicMatchPlayer WHERE DateCreated<?').get(asOf).latest : null;
  analytics.prepare('INSERT INTO DraftScoutingRuns VALUES (?,?,?,?,?,?)')
    .run(runId, DRAFT_SCOUTING_VERSION, asOf, JSON.stringify(meta), Number(publicAvailable), latest);
  const insertMatch = analytics.prepare('INSERT INTO DraftScoutingMatches VALUES (?,?,?,?,?,?)');
  for (const m of records.matches) insertMatch.run(runId, m.id, m.leagueId, m.date, m.kickoff, JSON.stringify(m));
  const undated = league.prepare(`SELECT LeagueId, COUNT(*) Matches FROM MatchLeague
    WHERE DatePlayed IS NULL OR datetime(DatePlayed) IS NULL GROUP BY LeagueId`).all();
  const insertUndated = analytics.prepare('INSERT INTO DraftScoutingUndated VALUES (?,?,?)');
  for (const row of undated) insertUndated.run(runId, row.LeagueId, row.Matches);

  // Prepare the live league once per supported policy. Older seasons and custom
  // cutoffs can be replayed from the same published evidence without source reads.
  const leagueIds = new Set(league.prepare("SELECT ExternalLeagueId id FROM LeagueSeasons WHERE Status<>'ended' AND ExternalLeagueId>0").all().map(r => r.id));
  leagueIds.add(ceiling);
  const insertHistory = analytics.prepare('INSERT INTO DraftScoutingHistories VALUES (?,?,?,?)');
  for (const leagueId of leagueIds) {
    const evidence = { matches: publishedMatches(analytics, runId, leagueId, asOf),
      excludedUndated: undated.filter(r => r.LeagueId <= leagueId).reduce((n, r) => n + r.Matches, 0) };
    for (const mode of META_MODES) {
      const history = summarizeDraftHistory(evidence, asOf, meta, mode);
      const { raw, ...summary } = history;
      insertHistory.run(runId, leagueId, mode, pack(summary));
    }
  }

  if (publicAvailable) {
    const insert = analytics.prepare('INSERT OR IGNORE INTO DraftScoutingPublicMatches VALUES (?,?,?,?,?,?)');
    // A small projection, streamed into Analytics; never copy public payloads or signup inputs.
    for (const row of publicDb.prepare(`SELECT MatchId,PlayerId,HeroId,Won,DateCreated FROM PublicMatchPlayer
      WHERE PlayerId>0 AND HeroId>0 AND Won IN (0,1) AND DateCreated<? ORDER BY MatchId,PlayerId`).iterate(asOf)) {
      if (Number.isFinite(Date.parse(row.DateCreated))) insert.run(runId, row.MatchId, row.PlayerId, row.HeroId, row.Won, new Date(row.DateCreated).toISOString());
    }
    if (hasTable(publicDb, 'PublicMatchAvailability')) {
      const insertAvailability = analytics.prepare('INSERT INTO DraftScoutingPublicAvailability VALUES(?,?,?,?)');
      for (const row of publicDb.prepare('SELECT MatchId,PlayerId,FirstObservedAtUtc FROM PublicMatchAvailability WHERE FirstObservedAtUtc<=?').iterate(asOf)) {
        insertAvailability.run(runId, row.MatchId, row.PlayerId, row.FirstObservedAtUtc);
      }
    }
    if (hasTable(publicDb, 'PublicPlayerSync')) {
      const insertSync = analytics.prepare('INSERT INTO DraftScoutingPublicSync VALUES (?,?,?)');
      for (const row of publicDb.prepare('SELECT PlayerId,LastSuccessAt FROM PublicPlayerSync').iterate()) insertSync.run(runId, row.PlayerId, row.LastSuccessAt);
    }
    const baselines = publicBaselines(analytics, runId, asOf);
    const from = new Date(now.getTime() - ANALYTICS_DEFAULTS.publicLookbackDays * day).toISOString();
    const query = analytics.prepare(`SELECT HeroId,Won,PlayedAt FROM DraftScoutingPublicMatches
      WHERE RunId=? AND PlayerId=? AND PlayedAt>=? AND PlayedAt<? ORDER BY MatchId`);
    const insertHeroes = analytics.prepare('INSERT INTO DraftScoutingPublicHeroes VALUES (?,?,?,?)');
    const players = analytics.prepare('SELECT DISTINCT PlayerId FROM DraftScoutingPublicMatches WHERE RunId=? AND PlayedAt>=?').all(runId, from);
    for (const { PlayerId } of players) {
      const rows = query.all(runId, PlayerId, from, asOf);
      for (const mode of META_MODES) insertHeroes.run(runId, mode, PlayerId, pack(publicHeroes(rows, meta, mode, baselines)));
    }
  }
  if (hasTable(publicDb, 'PublicHeroMetaSnapshots')) {
    const insertGlobal = analytics.prepare('INSERT INTO DraftScoutingGlobalMeta VALUES(?,?,?)');
    for (const row of publicDb.prepare('SELECT ObservedAtUtc,HeroesJson FROM PublicHeroMetaSnapshots WHERE ObservedAtUtc<=?').iterate(asOf)) {
      insertGlobal.run(runId, row.ObservedAtUtc, row.HeroesJson);
    }
  }
  // Replays depend on historical outcomes and the default patch calendar, not
  // on today's public collection. Reuse an identical report on repeated builds.
  const hash = createHash('sha256').update(`${MODEL_VERSION}:${DRAFT_EVALUATION_VERSION}:${DRAFT_TENDENCY_VERSION}`).update(JSON.stringify(meta.patches));
  for (const m of records.matches) hash.update(JSON.stringify([m.id, m.leagueId, m.date, m.kickoff, m.rad, m.dire, m.winner,
    m.players.map(p => [p.PlayerId, p.TeamId, p.HeroId]), m.draft]));
  for (const row of analytics.prepare('SELECT ObservedAtUtc,HeroesJson FROM DraftScoutingGlobalMeta WHERE RunId=? ORDER BY ObservedAtUtc').iterate(runId)) hash.update(JSON.stringify(row));
  for (const row of analytics.prepare(`SELECT a.MatchId,a.PlayerId,a.FirstObservedAtUtc,m.HeroId,m.Won,m.PlayedAt
    FROM DraftScoutingPublicAvailability a JOIN DraftScoutingPublicMatches m USING(RunId,MatchId,PlayerId)
    WHERE a.RunId=? ORDER BY a.MatchId,a.PlayerId`).iterate(runId)) hash.update(JSON.stringify(row));
  const dataKey = hash.digest('hex');
  const previous = analytics.prepare('SELECT ReportJson FROM DraftScoutingEvaluations WHERE DataKey=? ORDER BY RunId DESC LIMIT 1').get(dataKey);
  const lastEvaluation = !previous ? analytics.prepare('SELECT ReportJson FROM DraftScoutingEvaluations ORDER BY RunId DESC LIMIT 1').get() : null;
  const predictionEvidence = (match, cutoff, policy) => {
    const globalMeta = globalSnapshot(analytics, runId, cutoff, policy);
    if (!globalMeta.usable) return null;
    const players = {}, from = new Date(Date.parse(cutoff) - ANALYTICS_DEFAULTS.publicLookbackDays * day).toISOString();
    const baselines = new Map(analytics.prepare(`SELECT m.HeroId,COUNT(*) games,SUM(m.Won) wins
      FROM DraftScoutingPublicMatches m JOIN DraftScoutingPublicAvailability a USING(RunId,MatchId,PlayerId)
      WHERE m.RunId=? AND m.PlayedAt>=? AND m.PlayedAt<? AND a.FirstObservedAtUtc<=? GROUP BY m.HeroId`)
      .all(runId, from, cutoff, cutoff).map(r => [r.HeroId, (r.wins + 6) / (r.games + 12)]));
    const query = analytics.prepare(`SELECT m.HeroId,m.Won,m.PlayedAt FROM DraftScoutingPublicMatches m
      JOIN DraftScoutingPublicAvailability a USING(RunId,MatchId,PlayerId)
      WHERE m.RunId=? AND m.PlayerId=? AND m.PlayedAt>=? AND m.PlayedAt<? AND a.FirstObservedAtUtc<=? ORDER BY m.MatchId`);
    for (const p of match.players) {
      const rows = query.all(runId, p.PlayerId, from, cutoff, cutoff);
      players[p.PlayerId] = { publicHeroes: publicHeroes(rows, policy, 'adaptive', baselines),
        publicFresh: rows.some(r => Date.parse(cutoff) - Date.parse(r.PlayedAt) < 2 * day) };
    }
    return { globalMeta, players, key: createHash('sha256').update(JSON.stringify([globalMeta, players])).digest('hex') };
  };
  const evaluation = previous ? { ...JSON.parse(previous.ReportJson), asOf } : evaluateDraftHistory(records, meta,
    { previous: lastEvaluation ? JSON.parse(lastEvaluation.ReportJson) : null, predictionEvidence });
  analytics.prepare('INSERT INTO DraftScoutingEvaluations VALUES (?,?,?)').run(runId, dataKey, JSON.stringify(evaluation));
  return true;
}

export class DraftScoutingReader {
  constructor({ database = null, path = () => analyticsPaths().analytics, now = () => Date.now() } = {}) {
    this.database = database; this.path = path; this.now = now; this.cache = new Map();
  }

  read(leagueId, requestedAsOf, mode = 'adaptive', { getMeta, playerIds = [] } = {}) {
    let db = this.database;
    try {
      db ||= new Database(this.path(), { readonly: true, fileMustExist: true });
      db.pragma('busy_timeout = 500');
      return db.transaction(() => this.readSnapshot(db, leagueId, requestedAsOf, mode, getMeta, playerIds))();
    } catch (error) {
      if (error.status) throw error;
      if (!this.database && ['SQLITE_CANTOPEN', 'SQLITE_ERROR'].includes(error.code)) throw unavailable();
      throw error;
    } finally { if (!this.database) db?.close(); }
  }

  readSnapshot(db, leagueId, requestedAsOf, mode, getMeta, playerIds) {
    if (!hasTable(db, 'DraftScoutingRuns')) throw unavailable();
    const snapshot = db.prepare(`SELECT d.* FROM DraftScoutingRuns d JOIN AnalyticsRuns r USING(RunId)
      JOIN AnalyticsState s ON s.Id=1 WHERE r.Status='complete' AND d.RunId<=s.PublishedRunId AND d.Version=?
      ORDER BY d.RunId DESC LIMIT 1`).get(DRAFT_SCOUTING_VERSION);
    if (!snapshot) throw unavailable();
    const asOf = requestedAsOf < snapshot.AsOfUtc ? requestedAsOf : snapshot.AsOfUtc;
    const savedMeta = atCutoff(JSON.parse(snapshot.MetaJson), asOf);
    // Owner curation is configuration, not new match evidence. Reweight the
    // published facts for explicit policy edits; never fall back to raw sources.
    const meta = getMeta?.(asOf) || savedMeta;
    const samePolicy = signature(meta) === signature(savedMeta);
    const prepared = asOf === snapshot.AsOfUtc && samePolicy;
    const key = JSON.stringify([snapshot.RunId, leagueId, asOf, mode, signature(meta), meta.checkedAt]);
    let value = this.cache.get(key);
    if (!value) {
      const raw = publishedMatches(db, snapshot.RunId, leagueId, asOf);
      const summary = prepared ? db.prepare('SELECT Data FROM DraftScoutingHistories WHERE RunId=? AND LeagueId=? AND Mode=?').get(snapshot.RunId, leagueId, mode) : null;
      let history;
      if (summary) {
        const weighted = raw.map(m => ({ ...m, patch: patchAt(meta.patches, m.kickoff || m.date, Boolean(m.kickoff) || m.date.length > 10)?.key || null }));
        history = { ...unpack(summary.Data), raw: weighted, meta };
      } else {
        const excludedUndated = db.prepare('SELECT COALESCE(SUM(Matches),0) n FROM DraftScoutingUndated WHERE RunId=? AND LeagueId<=?').get(snapshot.RunId, leagueId).n;
        history = { ...summarizeDraftHistory({ matches: raw, excludedUndated }, asOf, meta, mode), meta };
      }
      value = { history, baselines: prepared ? null : publicBaselines(db, snapshot.RunId, asOf) };
      if (this.cache.size >= 3) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key, value);
    }
    const playerEvidence = ids => {
      const players = {};
      const from = new Date(Date.parse(asOf) - ANALYTICS_DEFAULTS.publicLookbackDays * day).toISOString();
      const recentFrom = new Date(Date.parse(asOf) - 30 * day).toISOString();
      const recentHeroes = db.prepare(`SELECT HeroId id,COUNT(*) games,SUM(Won) wins FROM DraftScoutingPublicMatches
        WHERE RunId=? AND PlayerId=? AND PlayedAt>=? AND PlayedAt<? GROUP BY HeroId
        ORDER BY games DESC,wins DESC,HeroId`);
      for (const id of ids) {
        const stored = prepared ? db.prepare('SELECT Data FROM DraftScoutingPublicHeroes WHERE RunId=? AND Mode=? AND PlayerId=?').get(snapshot.RunId, mode, id) : null;
        const heroes = stored ? unpack(stored.Data) : prepared ? [] : publicHeroes(db.prepare(`SELECT HeroId,Won,PlayedAt FROM DraftScoutingPublicMatches
          WHERE RunId=? AND PlayerId=? AND PlayedAt>=? AND PlayedAt<? ORDER BY MatchId`).iterate(snapshot.RunId, id, from, asOf), meta, mode, value.baselines);
        const success = db.prepare('SELECT LastSuccessAt FROM DraftScoutingPublicSync WHERE RunId=? AND PlayerId=?').get(snapshot.RunId, id)?.LastSuccessAt || null;
        const latest = db.prepare('SELECT MAX(PlayedAt) latest FROM DraftScoutingPublicMatches WHERE RunId=? AND PlayerId=? AND PlayedAt>=? AND PlayedAt<?').get(snapshot.RunId, id, from, asOf).latest;
        players[id] = { publicHeroes: heroes, recentPublicHeroes: recentHeroes.all(snapshot.RunId, id, recentFrom, asOf),
          publicGames: heroes.reduce((n, h) => n + h.games, 0),
          publicPracticeGames: heroes.reduce((n, h) => n + (h.practiceGames || 0), 0), lastPublicSuccessAt: success,
          publicFresh: Boolean(snapshot.PublicAvailable) && (this.now() - Date.parse(requestedAsOf) > 2 * day
            || Boolean(success && this.now() - Date.parse(success) < 2 * day)
            || Boolean(latest && this.now() - Date.parse(latest) < 2 * day)) };
      }
      const lastSuccessAt = Object.values(players).map(p => p.lastPublicSuccessAt).filter(Boolean).sort().at(-1) || null;
      return { players, coverage: { status: !snapshot.PublicAvailable ? 'unavailable' : ids.every(id => players[id].publicFresh) ? 'fresh' : 'partial / stale',
        latestMatchAt: prepared ? snapshot.LatestPublicMatchAt : db.prepare('SELECT MAX(PlayedAt) latest FROM DraftScoutingPublicMatches WHERE RunId=? AND PlayedAt<?').get(snapshot.RunId, asOf).latest,
        lastSuccessAt, lookbackDays: ANALYTICS_DEFAULTS.publicLookbackDays } };
    };
    const evidence = playerIds.length ? playerEvidence(playerIds) : null;
    const evaluation = hasTable(db, 'DraftScoutingEvaluations') ? db.prepare('SELECT ReportJson FROM DraftScoutingEvaluations WHERE RunId=?').get(snapshot.RunId) : null;
    const summary = evaluation ? JSON.parse(evaluation.ReportJson) : null;
    if (summary) delete summary.cases; // Detailed replay rows stay in Analytics.
    return { history: value.history, asOf, evaluation: summary, globalMeta: globalSnapshot(db, snapshot.RunId, asOf, meta),
      snapshot: { source: 'analytics', runId: snapshot.RunId,
      version: snapshot.Version, generatedAt: snapshot.AsOfUtc, stale: this.now() - Date.parse(snapshot.AsOfUtc) > ANALYTICS_DEFAULTS.sourceStaleHours * 3600000 },
      public: evidence };
  }
}
