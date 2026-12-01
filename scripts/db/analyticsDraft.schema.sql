-- Private scouting evidence. No signup MMR, screenshots, or session documents.
CREATE TABLE IF NOT EXISTS DraftScoutingRuns (
  RunId INTEGER PRIMARY KEY REFERENCES AnalyticsRuns(RunId) ON DELETE CASCADE,
  Version INTEGER NOT NULL, AsOfUtc TEXT NOT NULL, MetaJson TEXT NOT NULL,
  PublicAvailable INTEGER NOT NULL, LatestPublicMatchAt TEXT
);
CREATE TABLE IF NOT EXISTS DraftScoutingMatches (
  RunId INTEGER NOT NULL REFERENCES DraftScoutingRuns(RunId) ON DELETE CASCADE,
  MatchId INTEGER NOT NULL, LeagueId INTEGER NOT NULL, PlayedAt TEXT NOT NULL,
  StartAt TEXT, DataJson TEXT NOT NULL, PRIMARY KEY (RunId, MatchId)
);
CREATE INDEX IF NOT EXISTS idx_DraftScoutingMatches_Cutoff ON DraftScoutingMatches(RunId, LeagueId, PlayedAt);
CREATE TABLE IF NOT EXISTS DraftScoutingUndated (
  RunId INTEGER NOT NULL REFERENCES DraftScoutingRuns(RunId) ON DELETE CASCADE,
  LeagueId INTEGER NOT NULL, Matches INTEGER NOT NULL, PRIMARY KEY (RunId, LeagueId)
);
CREATE TABLE IF NOT EXISTS DraftScoutingHistories (
  RunId INTEGER NOT NULL REFERENCES DraftScoutingRuns(RunId) ON DELETE CASCADE,
  LeagueId INTEGER NOT NULL, Mode TEXT NOT NULL, Data BLOB NOT NULL,
  PRIMARY KEY (RunId, LeagueId, Mode)
);
CREATE TABLE IF NOT EXISTS DraftScoutingPublicMatches (
  RunId INTEGER NOT NULL REFERENCES DraftScoutingRuns(RunId) ON DELETE CASCADE,
  MatchId INTEGER NOT NULL, PlayerId INTEGER NOT NULL, HeroId INTEGER NOT NULL,
  Won INTEGER NOT NULL, PlayedAt TEXT NOT NULL, PRIMARY KEY (RunId, MatchId, PlayerId)
);
CREATE INDEX IF NOT EXISTS idx_DraftScoutingPublic_Player ON DraftScoutingPublicMatches(RunId, PlayerId, PlayedAt);
CREATE INDEX IF NOT EXISTS idx_DraftScoutingPublic_Cutoff ON DraftScoutingPublicMatches(RunId, PlayedAt);
CREATE TABLE IF NOT EXISTS DraftScoutingPublicSync (
  RunId INTEGER NOT NULL REFERENCES DraftScoutingRuns(RunId) ON DELETE CASCADE,
  PlayerId INTEGER NOT NULL, LastSuccessAt TEXT, PRIMARY KEY (RunId, PlayerId)
);
CREATE TABLE IF NOT EXISTS DraftScoutingPublicHeroes (
  RunId INTEGER NOT NULL REFERENCES DraftScoutingRuns(RunId) ON DELETE CASCADE,
  Mode TEXT NOT NULL, PlayerId INTEGER NOT NULL, Data BLOB NOT NULL,
  PRIMARY KEY (RunId, Mode, PlayerId)
);
CREATE TABLE IF NOT EXISTS DraftScoutingEvaluations (
  RunId INTEGER PRIMARY KEY REFERENCES DraftScoutingRuns(RunId) ON DELETE CASCADE,
  DataKey TEXT NOT NULL, ReportJson TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS DraftScoutingGlobalMeta (
  RunId INTEGER NOT NULL REFERENCES DraftScoutingRuns(RunId) ON DELETE CASCADE,
  ObservedAtUtc TEXT NOT NULL, HeroesJson TEXT NOT NULL,
  PRIMARY KEY(RunId,ObservedAtUtc)
);
CREATE TABLE IF NOT EXISTS DraftScoutingPublicAvailability (
  RunId INTEGER NOT NULL REFERENCES DraftScoutingRuns(RunId) ON DELETE CASCADE,
  MatchId INTEGER NOT NULL, PlayerId INTEGER NOT NULL, FirstObservedAtUtc TEXT NOT NULL,
  PRIMARY KEY(RunId,MatchId,PlayerId)
);
