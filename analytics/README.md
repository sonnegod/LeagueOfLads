# Analytics foundation

`Analytics.db` is a private, derived SQLite database. Its worker reads committed
league/public data, validates it, and publishes a generation of facts and
summaries. It does not calculate odds, create markets, or touch Betting wallets.

## Run locally

From the repository root with `ENVIRONMENT=DEV` in `.env`:

```bash
npm run analytics:build
npm run analytics:status
```

On PowerShell, use `npm.cmd` if execution policy prevents `npm.ps1`.
The build automatically creates/migrates `db/Analytics.db`. To initialize the
schema without reading source data, use `npm run analytics:init`.

Source databases must exist; they are opened read-only with `fileMustExist`.
Missing `public.db` is reported as unavailable, allowing league facts to build.
Missing/incompatible league schema fails the build and preserves the previous
publication. Restore/start the existing app's league database setup first.

Explicit paths are supported:

```bash
node scripts/analytics/build.js --league-db db/LadsData.db --public-db db/public.db --analytics-db db/Analytics.db
```

The target cannot be a source database or another existing application database.
Status reads do not create a missing database. Each run exits nonzero on failure
or an overlapping build. A lease protects job startup, and SQLite's single writer
and one publication transaction protect the build itself. An abandoned lease
expires after 30 minutes. A subsequent run marks abandoned run records interrupted.

## Draft scouting

Analytics builds now also publish private scouting evidence for Draft God. The
drafter reads that publication rather than aggregating the league/public source
databases when a draft opens. Live league history and public hero profiles are
prepared for adaptive, current-patch, and recent evidence policies. Board-specific
recommendations and confirmed-lineup comparisons still happen in the drafter.

This evidence has a separate scope from betting eligibility: it retains older
league records for historical replay, applies the existing five-year league and
180-day public windows at the selected cutoff, and does not import signup MMR or
screenshots into scouting tables. Historical cutoffs, stand-ins, and explicit
owner patch-policy edits are evaluated against the published evidence. Editing
private hero roles/traits remains available without a data rebuild.

Run `npm run analytics:build` once after deploying this migration. Existing nightly
analytics refreshes then update scouting too; no additional worker or cron job is
needed. An initialized database without a scouting publication returns a refresh
requirement when opening a draft; it never launches a build from the request.
The draft shows the scouting update time and warns when it exceeds 48 hours.
Requests newer than the publication use its cutoff rather than suggesting newer
games have already been included.

A failed full build preserves the previous publication. A failed scouting step
records `draft_scouting_build_failed` without blocking other analytics or betting,
and keeps the last valid scouting generation. Normal retention remains two
generations, with the last valid scouting generation retained during failures.
`npm run analytics:status` includes its run, cutoff, freshness, and whether it is
using an earlier generation. Scouting refreshes make no external API requests;
they consume the existing league/public ingestion results.

### Draft evidence and recommendations

The drafter separates draft assessment, recommendation priority, and evidence
strength. Evidence is a heuristic index from 0 to 100, not a win probability or
a measurement of predictive accuracy. Low/Medium/High thresholds are 1/40/70;
zero means Unknown. The rubric remains subject to future replay validation.

Hero evidence uses retained league observations plus 35% of fresh retained
public observations: `100 * (1 - exp(-(league + .35 * public) / 12))`.
Public-only evidence is capped at 39; fewer than ten retained league games
cannot exceed 69. Overdue scouting snapshots are capped at 39. Existing patch
transfer and recency weights determine the retained counts. Recorded practice
remains useful for familiarity when public collection becomes stale, while stale
public results are excluded from performance evidence.

Roster evidence combines mean player evidence (65%) and the weakest player
(35%), then weights player support at 80% and exact-five experience at 20%.
Untested rosters cannot reach High. Actual draft evidence combines player/hero
support (65%), observed matchup coverage (20%), and curated trait coverage (15%).
High requires six picks, supported assignments, curated position coverage, classified traits, and at least
50% matchup coverage. Unknown historical positions are never inferred from
today's roster order.

Nightly compressed scouting summaries include league/public hero evidence and
last-observed dates. Context requests combine those prepared signals for the
chosen five players. Refresh with `npm run analytics:build` to populate the new
metadata. No new tables, cron jobs, or per-draft source collection are required.

Recommendations reserve distinct players and require observed league or public
practice for the proposed player/hero assignment. Manual selection remains open
to unobserved heroes. Curated composition needs prioritize reliable lockdown,
initiation, waveclear, and tower pressure over miscellaneous trait counts. Missing
profiles suppress unsupported composition claims; suggestions expose their
supporting observations and cautions in the live draft.

### Scoring and chronological evaluation

The v5 assessment separates player lineup results from draft-specific signals.
Lineup results contribute `25 * (our smoothed average - opponent average)`;
hero specialization/practice contributes 50 times its side difference, broader
league hero results 10, observed hero matchups 20, hero pairs 12, and curated
composition coverage 6. The live assessment shows the baseline and draft
adjustment separately. These coefficients remain explicit policy choices,
not learned or calibrated probabilities.

Small player/hero records use a pooled prior. Broader hero outcomes exclude that
player's own hero games; broader player outcomes exclude the selected hero.
Each baseline is smoothed toward 50% with 20 retained observations. Their
additive prior is bounded to 20–80%, then blended with personal hero outcomes
using ten prior observations. Personal specialization is the difference from
that prior, so general player success is not automatically credited to every
hero. Borrowed evidence never increases personal sample counts or confidence.
Current public performance and recorded familiarity remain separate inputs.
Complete observed match-player heroes also support league hero/matchup/pair
aggregates for All Pick games without fabricating pick/ban chronology.

Analytics schema 10 adds `DraftScoutingEvaluations`. The existing scheduled build
evaluates at most the latest 1,000 eligible completed lineups, after at least 30
prior league matches, using the shared live assessment. Each game requires ten
distinct known players and heroes. All results from its UTC match day are
excluded, as are future games and later league IDs. This conservative cutoff
handles older date-only records without guessing series order. The latest
quarter of match days is reported separately; this is a monitoring window,
not an untouched test set used to select weights.

The report compares combined scoring, lineup baseline, draft signals alone,
and individual components. Accuracy counts correct directions among non-tied
scores before display rounding; decisions/ties and an all-game half-credit measure expose abstentions.
Patch/league/evidence splits are saved. Same-series games are correlated, so
these rates alone do not establish significance or causal draft benefit.
Public results, historical positions, present-day curated hero profiles and
private patch overrides are excluded from replay. Final player/hero assignments
are known: the report does not evaluate hypothetical recommendations or bans.
Default patch transfer uses the stored calendar; it does not reconstruct which
patch annotations were available to the site on that historical day.

Reports are built once, reused when inputs are unchanged, and incrementally
reuse earlier predictions after new games arrive. Corrected matches invalidate
their own result and affected later predictions. Both reports and detailed
replay rows follow the existing two-generation retention; browser contexts
receive summary metrics only. The Matchup overview displays the published
validation snapshot separately from the selected draft's evidence cutoff.
This scoring replay requires no API collection or new cron job. Run `npm run analytics:build` once
after deployment to apply the additive migration and populate the report.

### Team pick tendencies and global public priors

Live draft has a separate **Likely picks** view (`team-picks-v1`). This predicts
the next recorded hero choice, not the winner or the recommended best choice.
It uses selected players' league pools across team IDs, recent public practice,
and pick ordinal (1–5) from games with at least three selected roster members.
Only those members' heroes contribute to roster habits. Games without reliable
draft order contribute familiarity but never invented pick-phase observations.
Known assignments, curated positions, removed heroes and distinct-player
feasibility constrain the ranked pool. Unobserved player/hero combinations are
not turned into supported options just because a hero is globally popular.

`npm run draft:refresh-meta` collects one `/heroStats` response through the
shared OpenDota budget. `generatePublicMatchData.sh` invokes it before public
player/match collection and the existing Analytics refresh. There is at most one
attempt per UTC day, no per-player global call and no request from draft pages.
Failed collection keeps the last successful snapshot and allows the remaining
public/analytics jobs to continue. The source database keeps 180 days in
`PublicHeroMetaSnapshots`; it does not create extra database backups.

Only `pub_pick` and `pub_win` are used, excluding professional and Turbo counts.
Pick share divides a hero's picks by all hero picks: it is a share of player
selections, not appearances per ten-player match. OpenDota does not supply an
exact patch, mode or skill-bracket mix for this aggregate; the UI labels that
scope. Snapshots older than 72 hours, collected after the selected cutoff, or
predating a known new patch boundary are not usable. Broader league hero
popularity is the fallback. No private signup MMR is used to choose a bracket.

Global popularity supplies smoothing priors (8 observations for personal league
frequency, 12 for public frequency and roster habits, 8 for ordinal habits).
The choice model blends these distributions with bounded support-dependent
weights: league up to .55, fresh public up to .35 (stale practice .12), roster
up to .35, plus .1 prior weight. Public practice uses a 14-day recent count when
available. Win-rate adjustments are small: global hero win-rate deviation is
bounded to ±.10; fresh personal excess over the hero baseline, after accounting
for the player's other heroes, is bounded to ±.15. Both enter the multiplicative
weight as `exp(.5 * deviation)`. Stale public outcomes never contribute to that
performance adjustment. These coefficients are policy choices, not fitted
weights or calibrated pick probabilities. Global sample volume never increases
player evidence strength.

Analytics schema 11 projects dated globals and public first-observed timestamps.
The replay now also measures actual next-pick top-3/top-5 hit rates against a
most-played-roster baseline with the same observed candidate pool. Complete,
consistent draft order is required; the current pick and later actions are not
revealed to the predictor. Historical numbered positions remain unknown. All
eligible pick actions, including misses from unsupported pools, count in the
denominator. The latest quarter of match days is shown separately.

The global/public ablation compares the same public evidence with and without
global priors. It runs only when a global snapshot and each used public match's
first-observed timestamp predate the game's conservative UTC-day cutoff. Today's
global rates are never substituted for missing historical snapshots. Until
eligible games arrive, the report explicitly says that this paired comparison
is pending. This distinction matters: improvement in the league-only choice
model does not demonstrate a benefit from global rates. The existing winner
assessment is unchanged by this experimental choice model.

First deployment: `npm run draft:refresh-meta`, then `npm run analytics:build`.
Start a new draft (or choose a cutoff after collection) to use the new global
snapshot. Analytics projects published data only; it never fetches global stats
itself. Generation tables follow the existing bounded retention.

### Scouting workspace MVP

The default product workflow is Matchup → Scout & plan → Practice draft or Live
game draft. Matchup
selection populates both rosters and positions for confirmation. The brief shows
recorded league comfort, separate public practice over the latest 14 days,
collection freshness, and repeated picks by the selected roster. Historical
positions are not inferred. Plans organize picks and bans into Early, Middle,
and Late sections, plus goals and notes, with a
clipboard brief for manual sharing. Scouting icons and hero search open a section
picker; heroes can be dragged between sections or reordered within them. Clicking
a planned pick/ban icon removes it. Older picks and bans default to Early;
legacy backup targets appear under Early picks.
Draft shortlists follow the plan; model scores, predictions and validation are
secondary under Experimental analysis / Analysis.

Private preparation is stored in `DraftGodDrafts.StateJson`, separate from
analytics evidence. `DraftGodWorkspaces` and `DraftGodWorkspaceMembers` are
created additively on application startup; existing documents gain a nullable
workspace reference and remain in the site owner's private archive. They are
never automatically exposed to a team. A new team plan creates/selects its
season/team workspace, initially private to the site owner. In Saved plans →
Team access, the owner may invite known players as viewers or designate one
editor. A unique index enforces one designated editor; the site owner retains
management access. Access is invite-only; there is no subscription or automatic
roster-wide grant. Signed-in members receive navigation access from the current
membership table, not a cached session flag.

Every document read/write checks workspace membership. Viewers can read and
copy, but cannot create alternatives, save, delete, or manage access. Workspace,
our team and season are immutable for an existing plan. Updates retain optimistic
revision checks. Shared hero-profile and patch curation remains owner-only;
owner curation comments are omitted from member context responses. Team plan
notes and pool corrections never enter shared scouting history or performance
samples. Viewers use Refresh plan to load saved preparation changes;
simultaneous editing remains outside this MVP.

Practice draft uses the saved manual board, undo/redo, and Save alternative.
Live game draft is a separate read-only observer: incoming game data never
updates the plan's board, undo history, player assignments, or saved targets.
It subscribes to the existing shared live-match SSE connection only while the
tab is open, with the existing polling fallback. No new Steam/OpenDota requests,
worker, or database migration are added. A single game matching linked team IDs
or the selected roster is suggested automatically; ambiguous games require
selection. The viewer can confirm Radiant/Dire and first/second pick separately
from practice settings. The last observed draft is retained if the game leaves
the feed, with a notice instead of an inferred game result.

Live draft insights show remaining plan heroes, opponent pool options, repeated
pick-phase habits, and observed matchup associations against heroes already
picked. Actual phase habits require a complete ordered draft with bans and ten
picks; pick ordinals alone cannot establish phase history. Patterns show their
raw sample, and matchup associations require at least five retained league
games and a positive smoothed difference from that hero's general baseline.
These are historical associations rather than causal counter claims or win
probabilities. Used heroes leave suggestions and remain dimmed on the plan.
The current phase is inferred only when observed side/type counts match the
selected CM order. Live feed delay and availability still apply.

Captain-confirmed and hidden heroes affect only that plan's own-player pools.
Confirmation can override shared position hints but never creates games, wins,
or evidence confidence. New plans may inherit those corrections from the most
recent plan in the same workspace, restricted to players in the new confirmed
lineup; opponent-specific targets and notes are not inherited. No background
source collection is added by plan editing or workspace access. Existing public
and analytics jobs maintain the brief's observations.

## Signup-era scope

`SeasonStore` adopts old leagues into `LeagueSeasons`; those rows alone are not
proof of signup-era membership. The first included season is detected from a
saved signup title or a genuine submitted roster. Successful runs remember that
cutoff. Subsequent seasons, including draft/unlinked teams, retain their stable
`TeamSubmissionId` identities. Earlier warehouse leagues are excluded.

For an explicit known cutoff:

```bash
node scripts/analytics/build.js --first-season 3
```

The same override is available as `ANALYTICS_FIRST_SEASON_ID`. Use the actual
first signup season ID for the deployment, not a Dota league ID. If no signup
season exists yet, a successful empty build reports `no_signup_seasons`.

## Other seasons and historical previews

Normal builds already include completed signup-era seasons, regardless of which
league is active. To limit a build to one signup season:

```bash
node scripts/analytics/build.js --season-id 3
```

Use the internal `LeagueSeasons.SeasonId` here. This still enforces the signup-era
cutoff. It changes only the derived dataset, never the active league or sources.

For real data from an older league that predates signups, use an isolated preview:

```bash
node scripts/analytics/build.js --preview-league 19817
node scripts/analytics/build.js --preview-league 19817 --status
```

Here `19817` is a Dota league ID (Season 21 in the local warehouse). The default
output is `db/Analytics-preview-19817.db`, separate from `Analytics.db`. The CLI
refuses to write historical previews into the configured canonical Analytics
file. You may specify another separate `--analytics-db` path for offline inspection.

In Site Management → Analytics, select **Preview: League Of Lads
Season 21** in the Dataset dropdown after building it. The status reader selects
the corresponding preview file. SQLiteStudio can inspect its facts and summaries.

Preview teams use negative internal fact keys derived from the original team IDs;
the preview season key is the negative league ID. These are not signup submission
IDs. Team/group alignment comes from existing roster entries or legacy groups.
Player membership is always `unknown`, even if the source has a latest lineup or
signup-like records. Records are retained by player/team/stage for inspection,
but are never eligible for roster-only bets. The Betting reader refuses preview
generations. Missing dates/stages/stats remain flagged. No source signup/roster
rows are invented and no active league/status is changed.

## Published data and quality

- Seasons, teams, players, effective roster membership, official match/team/player
  facts, team records, and metric totals/means/min/max/population variances.
- Regular season, tiebreaker, playoff, and unknown stage are separate scopes.
- Rostered, stand-in, and unknown membership are separate aggregates.
- Last ten eligible games provide recent averages with explicit valid samples.
- Frozen signup MMR, pending submission MMR, and manual team averages are private
  inputs. Finalized rosters do not fall back to mutable form MMR when their frozen
  snapshot is missing. No screenshot payload is copied into Analytics.
- Private public-match K/D/A summaries cover the last 90 days and only records
  observed by the snapshot's as-of time. Elo is absent.

Matches require a valid winner/duration, two uniquely aligned league teams, ten
distinct player/stat records, and five participants on each side. Identical
duplicates are collapsed; conflicting duplicates reject the match. Active/ended
team alignment comes from `LeagueRosterEntries` where that table exists.
Unmapped teams, incomplete games, unresolved rehosts, and conflicting series
links are flagged and excluded. Unknown stage/time/roster membership is explicit.
Estimated roster periods are not silently treated as authoritative membership.

`PlayerTeamSeasonStats.MarketEligible` is a participation flag for rostered
regular-season games: at least five appearances AND strictly more than half the
team's official games. It is not a final permission to open/settle any bet.
Metric completeness, source quality, fixture readiness, and Betting's market
rules must also pass. Missing metric values stay null and reduce `Samples`;
Betting must hold a metric with missing required games rather than silently
settle it using a reduced denominator. GPM/XPM season totals are disabled in the
metric catalog; net worth is retained for analysis without being an initial market.

## Expanded EDW features (schema version 7)

Analytics now reads the normalized EDW tables without making OpenDota requests
or unpacking/copying compressed source responses. The build remains read-only
against `LadsData.db`; all new facts are derived in `Analytics.db`.

### Match time and availability

`MatchTeam.StartTimeUtc` is the preferred kickoff time. The EDW stores Unix
seconds; Analytics converts them to an ISO UTC instant. Older exact times in
`MatchSourceDetails` or `MatchLeague.DatePlayed` remain fallbacks. A date-only
value is never promoted to an exact midnight kickoff.

`SourceObservedAtUtc` is separate from kickoff. The latest valid core observation,
EDW successful import, or archived-response collection time is retained
conservatively. A historical import or repair does not pretend its current values
were available before that observation. Games observed after the build's as-of
time, or not completed by that time, are excluded. Rebuilding does not advance
the ingestion source-freshness watermarks.

Imported completed leagues without signup settings or team submissions stay
outside the normal dataset even if a later champion backfill assigned them an
internal season ID above the signup cutoff. Historical previews remain available.

### New tables

| Table | Contents |
|---|---|
| `MatchContextFacts` | Patch, scores, first-blood seconds, enrichment status, section coverage, observation time and feature version. |
| `PlayerPerformanceFacts` | Lane role, roaming, denies, level, wards placed/destroyed, stacks, stuns, neutral/ancient/objective kills, dewards per 10 minutes, contribution shares and kill participation. |
| `PlayerEconomyCheckpoints` | Exact gold earned, XP and last-hit observations at 10/20/30/40/50/60 minutes, only for matches that reached the checkpoint. |
| `TeamEconomyCheckpoints` | Gold/XP advantages and complete five-player economy totals at the same checkpoints. |
| `TeamPerformanceFacts` | Observed lead/deficit extremes, timeline coverage, 10k comeback/lost-lead outcomes, objective control and recorded fight outcomes. |
| `TeamfightFacts` | Per-side deaths/kills, damage, signed gold/XP changes, buybacks, inferred outcome and objectives recorded shortly afterward. |
| `PlayerItemTimings` | First recorded purchase per player/game/item, including pregame purchases. These are purchases, not final inventory. |
| `PlayerPerformanceStats` | Per-season/team/player/stage/membership summaries, including economy checkpoints, with separate valid samples per metric. |
| `TeamPerformanceStats` | Equivalent team summaries and economy checkpoints. |
| `PlayerHeroPatchStats` | Player/hero/patch/lane-role/stage/membership cohorts, games/wins and metric summaries with explicit samples. |
| `HeroItemStats` | First-purchase timing summaries by season, hero, patch, lane role, stage and item. Includes all appearances. |

Missing values stay null, while recorded zeroes count. Team damage/healing/net-worth
shares require the statistic for all five players and a nonzero team total.
Shares and kill participation are percentages from 0 to 100. `GoldEarned` comes
from `gold_t`, which is cumulative gold earned, not net worth. A missing checkpoint
is not filled from an earlier/later sample. Dewards per 10 minutes is
`(observer kills + sentry kills) * 600 / match duration in seconds`.

`Comeback10k` is a win/loss observation only for games with a recorded deficit of
at least 10,000 gold. `Lost10kLead` is a loss/win observation only for games with
a recorded lead of that size. Their `Samples` are those opportunities, their
`Total` is the number of successes, and `Average` is a fraction from 0 to 1.
Extremes are explicitly recorded-sample extremes; `GoldTimelineComplete` checks
every expected minute. No eligible lead/deficit means a null conversion metric.
`FirstTower`/`FirstRoshan` use the same 0/1 convention and stay null when no such
objective occurred or attribution is unknown. Known objective sections with no
events have zero counts; unavailable sections have null counts.

Fight outcomes are inferred from fewer deaths, then higher team gold delta for
equal deaths. Missing decisive data yields `unknown`. All five participants per
side are required for each fight total. Real pre-horn fights retain negative
timestamps. Objectives afterward are events within 90 seconds, before the next
recorded fight and within the match, not proof that the fight caused the objective.

Rate/share/checkpoint totals are disabled where a sum would be misleading.
Summaries use arithmetic per-game means and population variance. Lane role is the
recorded lane classification, not a claim about carry/support position. Unknown
patch and lane role use `unknown` and `0`, respectively. Patch and lane cohorts
stay separate; small cohorts are not presented as reliable rankings.

### Betting and highlights

`readSeasonPerformanceInputs()` in `analytics/bettingInputs.js` provides a private,
bounded, versioned contract for the new player/team summaries and hero contexts.
It refuses historical-preview generations. Existing market definitions, prices,
settlement metrics, eligibility and accepted tickets are unchanged. New features
must pass temporal model validation before a Betting model consumes them; unused
feature bundles are not added to existing Betting input snapshots.

Automatic league highlights also recognize dewarding, stacking, stuns, recorded
10k comebacks, clean five-kill fights, strong fights followed by objectives,
farming checkpoints, team contributions, early item purchases and Roshan control. They share existing daily
quotas, moderation, correction/withdrawal and stand-in labeling. No public-match,
signup MMR or other private pricing inputs enter the public templates.

Initial editorial thresholds are 80 last hits at 10 minutes / 180 at 20;
45% team hero damage with 30,000 damage, 60% team healing with 10,000 healing,
or 90% kill participation with at least 20 team kills. Contribution denominators
require all five players' relevant statistics. These are standout single-game
moments, not role-adjusted rankings. Early purchases use first recorded purchase
times after the horn: Blink by 12 minutes, BKB by 18, Battle Fury by 14,
Radiance by 16, or Aghanim's Scepter by 15. They do not claim inventory completion
or patch records. Roshan control requires at least three recorded kills with
available objective data. Gold earned at checkpoints is cumulative earned gold,
not net worth. Supporting details are an explicit public allowlist.

Run `npm run analytics:build` to migrate and rebuild the normal signup-era dataset.
Or use Site Management → Betting → Refresh Analytics and Betting to run the complete
existing refresh pipeline. A signup-only season has no match features yet.
For historical viewing, create an isolated preview, for example:

```bash
node scripts/analytics/build.js --preview-league 19264
```

This writes `Analytics-preview-19264.db`, not the live Analytics dataset. The admin
Analytics widget reports enriched matches, EDW UTC start times and known patches.
All new facts follow the existing atomic publication and two-generation retention.

## Automatic highlights and recaps

Every successful Analytics build generates and validates league-only stories,
then publishes them in the same transaction as the fact generation. No separate
command or manual migration is required. Scheduled and admin-requested builds run this
step automatically; a failed build preserves both the prior facts and stories.

The first templates cover standout farming, experience, hero/tower damage,
healing, kills, assists, deathless wins, recorded season highs, winning streaks
and streak endings, hero popularity/variety, and official champion game records.
Season highs compare validated games in the same season/stage through a stated
match ID, with at least five games and complete metric coverage. Stand-in
performances are labeled; unknown membership is explicitly unclassified.
Stories never imply pre-signup all-time records. Comebacks require observed
gold timeline evidence rather than an inference from the final result.

Daily recaps cover the previous completed calendar day in `America/New_York`.
Weekly recaps cover Monday–Sunday and publish after that week closes. Both use
verified match start times, not source upload times or legacy date-only fields.
They summarize games, team win leaders, recorded total kills, and GPM/XPM average
leaders where at least five valid appearances and complete metric coverage exist.
Recaps cover all stages/appearances, including labeled stand-ins. Recorded 10k
comebacks and standout dewarding also appear when available. Undated games
are excluded and that limitation is stated. Empty periods produce no recap.
The next successful build publishes the most recently completed day/week;
older backfilled recaps remain inspectable candidates. It does not fill a feed
with historical daily recaps after a long outage.

Up to five daily stories, including daily recaps, publish across all builds of a
local calendar day. Weekly recaps are additional. A player can occupy at most
one daily slot, a team at most two, and a category at most two. Selection
reserves room for two distinct player moments when eligible candidates
are available, preferring different categories, within the same five-story budget.
League stories retain their score ordering in the other slots; unused slots can
be filled by either kind. Existing publications keep their slots across rebuilds. Single-game
candidates have a 48-hour window from their first Analytics observation; older
matches newly discovered by Analytics retain their actual played date (or an
unverified-date label). No story is described as played overnight merely because
it was ingested overnight. Current hero/champion summaries keep stable identities
and are revised when their supporting facts change.

Stories use stable fingerprints and retain publication/revision history beyond
the two retained fact generations. Identical reruns create no duplicate stories
or revisions. Source corrections revise stories; invalid supporting records
withdraw them. Withdrawn/hidden stories still consume their original daily slot.
Filtered `--season-id` builds do not withdraw other seasons' publications.

In **Admin → League → Highlights**, available during an active league and hidden
during signup/setup, **Automatic highlights** shows published, candidate, or withdrawn stories, with
20-row pagination. Admins can hide/unhide stories, edit their title/body, restore
generated text, or pause/resume new publication. Overrides survive rebuilds.
If source facts change underneath edited text, the override remains stored but
is held out of the public feed until an admin reviews/saves it or restores
generated text. Pausing stops new publications; correction/withdrawal processing
continues. Admin changes are audited with the existing acting-admin context.

The homepage shows a compact public feed when published signup-era content
exists, for logged-in and anonymous users. It opens on the **Content** parent
tab, with highlights/recaps, signup announcements, and offseason champions.
**League Info** contains the active league or last champion's season; those
league views load when that tab is opened. Content is a catch-up feed for league
players: **Season watch** shows the current stage and up to three standout team
runs, a featured headline leads with published stage/series stories and recaps,
and **Player moments** is a notification table with when, player/team, achievement,
and a match link. Hero icons identify single-game player moments. The desktop
overview puts the featured story and compact season watch above a visible
**On the scoreboard** series list and the player table. Expand a series for its
individual games or open **All games** for the paginated result history.
Visible row counts respond to the remaining viewport height;
extra items use pages, and story details, champion player cards, and full game
results open in accessible dialogs. Narrow screens stack the panels. Team form
includes season and stage game W–L records and the latest linked series score.
Unverified historical series scores are labeled as recorded, not completed;
missing imported games or conflicting teams suppress the score entirely.
The **Overnight** filter covers the
last 24 hours; **Last week** covers the last 7 days. These are rolling windows,
separate from the completed calendar periods used to generate daily/weekly
recaps. All displayed match times use New York time. Season watch is current
season context rather than a time-filtered leaderboard; ended seasons show
strong finishes rather than describing them as ongoing runs. Form compares up
to five recorded games within one stage, requires at least three games,
and highlights three consecutive recent wins or at least four wins from five.
It makes no qualification/seeding claims.

Builds now publish group/playoff hot runs, the opening of tiebreaker/playoff
stages, and verified reverse sweeps. Reverse sweeps require a known BO3/BO5
format from an explicitly linked bracket slot (or an explicit source format),
the complete linked game set, verified non-overlapping start times, and a legal
final score. BO3 requires loss/win/win; BO5 requires loss/loss/win/win/win.
Incomplete series, missing dates/formats, rejected games, and extra games after
the clincher do not produce comeback claims. Corrections withdraw invalid
stories through the existing revision pipeline. Season watch respects hidden
or review-held hot-run stories; publication pause still allows fact snapshots
to update, just as it does for game results.

`GET /api/analytics/dashboard?period=overnight&leagueId=100&limit=10&before=123`
returns a bounded, explicit results projection, up to ten recent series (or
standalone games), and whole-window counts from one
published generation. The period can be `overnight` or `week`; optional league,
cursor, and limit parameters follow the highlight API's bounds. Dates must be
verified for inclusion. Reads use only derived Analytics facts, are cached for
15 seconds, and never read the warehouse or private features.

Series scores include all their recorded games, even if only the latest game
falls in the requested window. A regular-season BO2 is final only with both
source-linked games imported, verified times and consistent teams. Playoff
finals use the existing complete BO3/BO5 checks. Other scores say **Recorded
score**. No inferred series format is written back to the source database.

The highlight API is
`GET /api/analytics/highlights?leagueId=100&limit=6&before=123` (filters/cursor
optional, limit at most 20; `period=overnight|week` filters player appearances by
played time, and league events by occurred time when verified, otherwise
publication time). Reads are cached for 15 seconds, query published
content only, and return explicit public fields. They never scan the warehouse.
The UI loads ten game results and twenty highlight rows at a time, up to fifty
of each per view, without background polling. Admin moderation retains its
story cards and controls.

For a historical preview, rebuild and select it in Site Management → Analytics:

```bash
node scripts/analytics/build.js --preview-league 19817
```

Preview story generation/publication stays inside `Analytics-preview-19817.db`
and is inspectable in Site Management/SQLiteStudio. For homepage layout testing,
sign in as a site manager and open `/?previewLeague=19817`, or choose this dataset in
Site Management → Analytics and click **Preview on homepage**. The banner's **Exit preview** button
restores the normal feed. This uses a protected, read-only endpoint with the same
published/hidden/review filters and public story fields as the normal feed.
The historical dashboard has a **Historical season** filter, populated from the
preview generation through a protected results endpoint. It includes undated
results with an explicit date-unavailable label, rather than claiming they
occurred in a recent window. The public endpoint rejects preview generations; preview content cannot enter
the canonical homepage feed or be read by a non-admin through the preview route.
Legacy matches without verified timestamps generate performance stories but
cannot enter dated daily/weekly recaps until their EDW start times are available.

### Added content tables

| Table | Purpose |
| --- | --- |
| `HeroFacts` | Hero names used by a fact generation's league templates. |
| `ChampionFacts` | Official signup-season champion team, when set and aligned. |
| `GroupFacts` | Names for the season's group alignments. |
| `SeriesFacts` | Linked league series, authoritative playoff format/round context, and source match count used to validate complete series stories and dashboard scores. |
| `HighlightMatchHistory` | First Analytics observation of each season/match; prevents old candidates becoming new on every rerun. |
| `HighlightEvents` | Generated stories, supporting evidence/comparison scope, fingerprints, revisions, publication state, and persistent admin overrides. |
| `HighlightRevisions` | Durable generated, published, corrected, withdrawn, and moderated versions, including acting admin IDs. |
| `HighlightSettings` | Persistent publication pause state for this database. |

`HeroFacts`, `ChampionFacts`, `GroupFacts`, and `SeriesFacts` are scoped to retained generations. Content
history/settings intentionally survive generation cleanup and are included in
the existing whole-database Analytics backups. `HighlightEvents` includes
unpublished candidates; filter `Status = 'published' AND Hidden = 0 AND
OverrideNeedsReview = 0` when inspecting the public collection.

## Source freshness and time provenance

Ingestion jobs add `SourceLoadRuns` in their own source database. A partial or
failed job never advances the last successful watermark. A 48-hour limit is
calculated from that watermark, not from the Analytics build time or last match
date. Existing source data is `untracked` until an instrumented job runs.

League jobs record API start time in `MatchSourceDetails` and correct
`MatchLeague.DatePlayed` for the matches they actually fetch. Series dates now use
the actual New York match day. Analytics prefers the expanded EDW UTC instant
when available. Date-only records without an exact EDW/API time are not converted
into invented exact times; they carry an unknown timestamp. Historical
replay cannot be reconstructed by changing an as-of date against today's mutable
source database; it needs retained source/feature snapshots.

History batches and individual parsed-match writes are transactional. Failed
inserts do not leave half-parsed matches that get skipped forever. Detail parsing
is restricted to the active league; partial loads retain their previous successful
watermark while the nightly wrapper still builds independently valid facts.

Public ingestion now includes upcoming signup players, pages the 90-day history,
and records each observed match/player in `PublicMatchAvailability`. Legacy rows
without availability do not enter private features until observed by that job.
Partial/public-source failure is a quality signal; the Betting engine must choose
a validated league-only fallback or hold prices. The pagination parameters are
documented by the [OpenDota API](https://docs.opendota.com/).

## Consumer and API boundaries

`readSeasonBettingInputs(db, seasonId)` in `bettingInputs.js` is a server-only
interface. It pins one published generation in a read transaction and returns
season-scoped facts, metric completeness/participation flags, source freshness,
and private inputs. The Betting engine owns forecasts, margins, pool
movement, market creation, accepted prices, and settlement in `Betting.db`.
It must retain the consumed input snapshot and generation reference: Analytics
keeps only two complete data generations and up to 100 run metadata records.

`GET /api/site-management/league-analytics/status` is restricted to site managers.
It returns an explicit operational projection: last run,
counts, source watermarks, and aggregated issue codes. It excludes feature values,
raw rows, source paths, screenshots, and exception text. Site Management → Analytics
shows this status with a manual refresh. Highlight moderation remains in the
league-admin Highlights tab through `/api/admin/analytics/highlights`; this limited
router does not expose Analytics status, catalog or homepage preview endpoints. Highlight
routes return only curated league content; the public route never reads private
features. No homepage background polling is added for highlights.

## Deployment and scheduled jobs

Deployments retain the existing Analytics publication and restart PM2 without
running data builds. Scheduled jobs or admin refreshes create the next generation
and apply Analytics schema migrations. The first build can report untracked sources;
the next successful league/public jobs establish real freshness watermarks.
Ingestion tables/indexes are additive and created by those jobs automatically.

`nightlyRun.sh` runs Analytics after league ingestion. With no active league, it
records a verified no-active-league check and still builds signup/history facts.
The existing public wrapper remains its own job; whichever successful public
snapshot is available is recorded explicitly. The replacement Betting worker now runs after Analytics, including
between active seasons. Admin edits and changed Discord fixtures queue separate
refreshes. See [betting/README.md](../betting/README.md).
`backupDatabases.sh all` now includes SQLite-safe Analytics backups.

On the server, to build/inspect immediately after deployment:

```bash
cd /root/LeagueOfLads
node scripts/analytics/build.js
node scripts/analytics/build.js --status
```

No manual Analytics SQL migration is required. This worker does not contact APIs.
It does not fabricate freshness for existing source files.

## Verification and remaining phases

```bash
npm run test:analytics
```

Tests cover scope, roster/stand-ins, participation, metric completeness, source
availability/freshness, private projection, publication rollback, bounded
generations, overlapping jobs, public paging/validation, highlight quotas,
daily/weekly time boundaries, corrections/withdrawals, moderation, and preview
isolation. See `AnalyticsOverhaul.md` for the full plan. Event-triggered refresh, canonical scheduling, and the initial Betting
models/markets/wallets are implemented separately in Betting. Eligible validated
markets publish automatically; unsupported formats and insufficient signup-era
history hold prices. Further private-model calibration remains a later phase.

Version 8 adds `PrivatePendingRosterSlots` for admin-declared Player TBD slots.
It retains the private estimated MMR alongside its team and slot, with no fake
player identity. `PrivateTeamFeatures` includes that estimate in the five-slot
average and labels the roster `provisional_roster`. Confirmed player membership
remains separate. Public projections show only the pending count; estimates do
not enter browser responses. Confirming a slot uses its actual player/MMR and
effective membership, without rewriting the original signup submission.
