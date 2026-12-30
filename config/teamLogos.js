import Database from 'better-sqlite3';
import {fileURLToPath} from 'node:url';

const cacheFile = fileURLToPath(new URL('../db/TeamLogos.db',import.meta.url));
const maxBytes = 1024*1024;
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
// Zero and the all-ones uint64 are both used for missing files.
const validId = id=>typeof id==='string' && /^[1-9]\d{0,19}$/.test(id) && BigInt(id)<18446744073709551615n;

// Steam sends uint64 handles as JSON numbers. Preserve the original digits
// before JSON.parse can round them, including on Node 20.
export function parseSteamLogos(text) {
  return JSON.parse(text.replace(/("(?:radiant_logo|dire_logo|logo)"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"'));
}

async function request(url,fetchImpl) {
  const response = await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw Object.assign(new Error('Steam request failed'),{status:response.status});
  return response;
}

async function steam(method,params,{apiKey,fetchImpl=fetch}) {
  if (!apiKey) throw new Error('Missing STEAM_API_KEY');
  const url = new URL(`https://api.steampowered.com/${method}/v1/`);
  url.search = new URLSearchParams({...params,key:apiKey});
  return parseSteamLogos(await (await request(url,fetchImpl)).text());
}

async function lookupTeamLogo(teamId,names,options) {
  const data = await steam('IDOTA2Match_570/GetTeamInfoByTeamID',
    {start_at_team_id:teamId,teams_requested:1},options);
  const team = data.result?.teams?.[0];
  if (!team) return null;
  // A range lookup can return a different team. Some responses omit team_id.
  const normalize = name=>String(name??'').trim().replace(/\s+/g,' ').toLowerCase();
  const matches = team.team_id!=null ? Number(team.team_id)===teamId
    : normalize(team.name) && names.some(name=>normalize(name)===normalize(team.name));
  return matches && validId(team.logo) ? team.logo : null;
}

// Steam history supplies the sequence number. Its sequence endpoint supplies
// the handles for both teams, even when the team has since changed names.
export function createLogoLookup(cache,options) {
  const matches = new Map();
  return async ({TeamId,TeamName,Aliases,MatchId,LeagueId})=>{
    let sequence = cache.sequence(LeagueId,MatchId);
    if (!sequence) {
      const current = await lookupTeamLogo(TeamId,[TeamName,...JSON.parse(Aliases)],options);
      if (current) return current;
      // Recover an older game's sequence on installations without cached history.
      const history = await steam('IDOTA2Match_570/GetMatchHistory',
        {league_id:LeagueId,start_at_match_id:MatchId,matches_requested:10},options);
      const games = history.result?.matches??[];
      cache.remember(LeagueId,games);
      const game = games.find(g=>g.match_id<=MatchId && [g.radiant_team_id,g.dire_team_id].includes(TeamId));
      if (!game) return null;
      MatchId = game.match_id;
      sequence = cache.sequence(LeagueId,MatchId);
      if (!sequence) return null;
    }
    if (!matches.has(sequence)) {
      const data = await steam('IDOTA2Match_570/GetMatchHistoryBySequenceNum',
        {start_at_match_seq_num:sequence,matches_requested:1},options);
      matches.set(sequence,data.result?.matches?.[0]);
    }
    const game = matches.get(sequence);
    if (game?.match_id!==MatchId || game.leagueid!==LeagueId || game.match_seq_num!==sequence) return null;
    const logo = game.radiant_team_id===TeamId ? game.radiant_logo
      : game.dire_team_id===TeamId ? game.dire_logo : null;
    return validId(logo)?logo:null;
  };
}

async function downloadLogo(logoId,options) {
  const {data} = await steam('ISteamRemoteStorage/GetUGCFileDetails',{appid:570,ugcid:logoId},options);
  const url = new URL(data.url);
  if (url.origin!=='https://cdn.steamusercontent.com' || !url.pathname.startsWith(`/ugc/${logoId}/`) ||
      Number(data.size)>maxBytes) throw new Error('Unexpected Steam logo metadata');
  const response = await request(url,options.fetchImpl??fetch);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length>maxBytes) throw new Error('Steam logo too large');
    chunks.push(chunk);
  }
  const image = Buffer.concat(chunks);
  if (length<45 || !image.subarray(0,16).equals(pngHeader) ||
      [image.readUInt32BE(16),image.readUInt32BE(20)].some(size=>!size || size>2048) ||
      image.toString('ascii',length-8,length-4)!=='IEND') {
    throw new Error('Invalid Steam logo');
  }
  return image;
}

export function openLogoCache(file=cacheFile) {
  const db = new Database(file,{timeout:500});
  db.exec(`CREATE TABLE IF NOT EXISTS TeamLogos(
    TeamId INTEGER PRIMARY KEY,LogoId TEXT,Image BLOB,CheckedAt INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS TeamLogoIds ON TeamLogos(LogoId) WHERE LogoId IS NOT NULL;
  CREATE TABLE IF NOT EXISTS MatchSequences(
    MatchId INTEGER PRIMARY KEY,LeagueId INTEGER NOT NULL,Sequence INTEGER NOT NULL
  )`);
  const findSequence = db.prepare('SELECT Sequence FROM MatchSequences WHERE LeagueId=? AND MatchId=?').pluck();
  const saveSequence = db.prepare('INSERT OR IGNORE INTO MatchSequences VALUES(?,?,?)');
  const info = db.prepare('SELECT LogoId,CheckedAt FROM TeamLogos WHERE TeamId=?');
  const touch = db.prepare(`INSERT INTO TeamLogos(TeamId,CheckedAt) VALUES(?,?)
    ON CONFLICT(TeamId) DO UPDATE SET CheckedAt=excluded.CheckedAt`);
  const save = db.prepare(`INSERT INTO TeamLogos(TeamId,LogoId,Image,CheckedAt) VALUES(?,?,?,?)
    ON CONFLICT(TeamId) DO UPDATE SET LogoId=excluded.LogoId,Image=excluded.Image,
      CheckedAt=excluded.CheckedAt`);
  const read = db.prepare('SELECT Image FROM TeamLogos WHERE TeamId=? AND LogoId=?').pluck();
  const list = db.prepare('SELECT TeamId,LogoId FROM TeamLogos WHERE LogoId IS NOT NULL');
  return {
    close:()=>db.close(),
    sequence:(league,match)=>findSequence.get(league,match),
    remember:db.transaction((league,games)=>{
      for (const {match_id,match_seq_num} of games) {
        if (Number.isSafeInteger(match_id)&&match_id>0&&Number.isSafeInteger(match_seq_num)&&match_seq_num>0) {
          saveSequence.run(match_id,league,match_seq_num);
        }
      }
    }),
    info:id=>info.get(id),
    checked:id=>touch.run(id,Date.now()),
    get:(id,logoId)=>read.get(id,logoId),
    withLogos(teams) {
      const ids = new Map(list.all().map(row=>[row.TeamId,row.LogoId]));
      return teams.map(team=>({...team,LogoId:ids.get(team.TeamId)??null}));
    },
    async refresh(teamId,logoId,options) {
      if (!Number.isSafeInteger(teamId)||teamId<=0||!validId(logoId)) return false;
      if (info.get(teamId)?.LogoId===logoId) {
        touch.run(teamId,Date.now());
        return false;
      }
      const image = await downloadLogo(logoId,options);
      return save.run(teamId,logoId,image,Date.now()).changes>0;
    },
  };
}

let cache;
// A missing or busy image cache must not stop a team page from loading.
function useCache(read,fallback) {
  try {
    cache??=openLogoCache();
    return read(cache);
  } catch (error) {
    if (!(error instanceof Database.SqliteError)) throw error;
    console.warn('Team logo cache unavailable:',error.code);
    return fallback;
  }
}

export function withTeamLogos(teams) {
  return useCache(store=>store.withLogos(teams),teams);
}

export function rememberTeamMatches(leagueId,games) {
  useCache(store=>store.remember(leagueId,games));
}

export function teamLogoId(teamId) {
  return useCache(store=>store.info(Number(teamId))?.LogoId??null,null);
}

export function serveTeamLogo(req,res) {
  const {teamId,logoId} = req.params;
  if (!/^[1-9]\d{0,9}$/.test(teamId)||!validId(logoId)) return res.sendStatus(404);
  const image = useCache(store=>store.get(Number(teamId),logoId),null);
  if (!image) return res.sendStatus(404);
  res.set('Cache-Control','public, max-age=2592000, immutable');
  res.set('X-Content-Type-Options','nosniff');
  return res.type('png').send(image);
}
