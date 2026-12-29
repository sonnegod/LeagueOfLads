import {createHmac,randomBytes} from 'node:crypto';
import {currentSeasonRoster} from '../betting/rosterMembership.js';
import {localToUtc} from '../betting/scheduleParser.js';
import {MIN_SURVEY_PLAYERS,RANKED_VOTE_POINTS,SURVEY_LIMITS,SURVEY_QUESTION_TYPES,SURVEY_SIGNUP_ROLES,
  surveyPlayersForQuestion,validateSurveyAnswers} from '../shared/surveys.js';

export const SURVEY_ID_PATTERN = /^[a-f0-9]{24}$/;
const PAGE_SIZE = 25;
const fail = (message,status=400) => {throw Object.assign(new Error(message),{status});};

function surveyTime(value,label) {
  const match = typeof value === 'string' && value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) fail(`Enter a valid ${label} date and time.`);
  const [year,month,day,hour,minute] = match.slice(1).map(Number);
  const result = localToUtc({year,month,day,hour,minute});
  if (result.error === 'ambiguous_dst_time') fail(`That ${label} time occurs twice in New York. Choose another time.`);
  if (result.error) fail(`Enter a valid ${label} date and time in New York.`);
  return result.utc;
}

function metadata(row, now) {
  const time = now.toISOString();
  return {id:row.SurveyId,title:row.Title,requireSignIn:Boolean(row.RequireSignIn),anonymous:Boolean(row.Anonymous),
    opensAt:row.OpensAtUtc,closesAt:row.ClosesAtUtc,seasonName:row.SeasonName,
    status:time < row.OpensAtUtc ? 'upcoming' : time >= row.ClosesAtUtc ? 'closed' : 'open'};
}

export function readOpenSurveyLinks(db,now=new Date()) {
  const time = now.toISOString();
  return db.prepare(`SELECT SurveyId AS id,Title AS title,ClosesAtUtc AS closesAt FROM Surveys
    WHERE OpensAtUtc<=? AND ClosesAtUtc>? ORDER BY ClosesAtUtc,CreatedAtUtc,SurveyId`).all(time,time);
}

export function createSurveyStore(db,{secret,audit=()=>{}}) {
  db.exec(`CREATE TABLE IF NOT EXISTS Surveys (
    SurveyId TEXT PRIMARY KEY, Title TEXT NOT NULL, RequireSignIn INTEGER NOT NULL, Anonymous INTEGER NOT NULL,
    OpensAtUtc TEXT NOT NULL, ClosesAtUtc TEXT NOT NULL, CreatedAtUtc TEXT NOT NULL,
    SeasonName TEXT, QuestionsJson TEXT NOT NULL, PlayersJson TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS SurveyResponses (
    ResponseId INTEGER PRIMARY KEY AUTOINCREMENT, SurveyId TEXT NOT NULL REFERENCES Surveys(SurveyId),
    VoterKey TEXT NOT NULL, RespondentName TEXT, SubmittedAtUtc TEXT NOT NULL, AnswersJson TEXT NOT NULL,
    UNIQUE(SurveyId,VoterKey)
  );
  CREATE INDEX IF NOT EXISTS idx_SurveyResponses_SurveyId ON SurveyResponses(SurveyId,ResponseId);`);

  const surveyRow = db.prepare('SELECT * FROM Surveys WHERE SurveyId=?');
  const playerName = db.prepare('SELECT CAST(PlayerName AS TEXT) AS name FROM PlayerInfo WHERE PlayerId=?');
  const submitted = db.prepare('SELECT 1 FROM SurveyResponses WHERE SurveyId=? AND VoterKey=?');
  const count = db.prepare('SELECT COUNT(*) FROM SurveyResponses WHERE SurveyId=?').pluck();
  const voterKey = (id,{accountId,guestId}) => accountId || guestId
    ? createHmac('sha256',secret).update(`survey:${id}:${accountId ? `account:${accountId}` : `guest:${guestId}`}`).digest('hex')
    : null;

  function get(id) {
    const row = SURVEY_ID_PATTERN.test(id) && surveyRow.get(id);
    if (!row) fail('Survey not found.',404);
    return row;
  }

  function candidates() {
    const season = db.prepare(`SELECT SeasonId,LeagueName,Status FROM LeagueSeasons WHERE Status IN ('active','ended')
      ORDER BY Status='active' DESC,SeasonId DESC LIMIT 1`).get();
    if (!season) return {season:null,players:[]};
    const teams = new Map(db.prepare('SELECT TeamSubmissionId,TeamName FROM SeasonTeams WHERE SeasonId=?').all(season.SeasonId)
      .map(team => [team.TeamSubmissionId,String(team.TeamName)]));
    const signupRoles = new Map();
    for (const {PlayerId,Slot} of currentSeasonRoster(db,season.SeasonId,season.Status,{finalized:false})) {
      const role = Slot+1;
      if (SURVEY_SIGNUP_ROLES.includes(role)) {
        const previous = signupRoles.get(PlayerId);
        signupRoles.set(PlayerId,previous===undefined||previous===role?role:null);
      }
    }
    const players = new Map();
    for (const {PlayerId,TeamSubmissionId} of currentSeasonRoster(db,season.SeasonId,season.Status,{finalized:true})) {
      if (!Number.isSafeInteger(PlayerId) || PlayerId <= 0 || players.has(PlayerId)) continue;
      players.set(PlayerId,{id:PlayerId,name:playerName.get(PlayerId)?.name || `Player ${PlayerId}`,team:teams.get(TeamSubmissionId),
        signupRole:signupRoles.get(PlayerId)??null});
    }
    return {season:{id:season.SeasonId,name:season.LeagueName},players:[...players.values()]
      .sort((a,b) => a.name.localeCompare(b.name,undefined,{sensitivity:'base'}) || a.id-b.id)};
  }

  function create(input, now=new Date()) {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title || title.length > SURVEY_LIMITS.title) fail(`Enter a survey name of up to ${SURVEY_LIMITS.title} characters.`);
    if (typeof input.requireSignIn !== 'boolean' || typeof input.anonymous !== 'boolean') fail('Choose sign-in and anonymity settings.');
    const opensAt = surveyTime(input.opensAt,'opening'), closesAt = surveyTime(input.closesAt,'closing');
    if (closesAt <= opensAt) fail('The closing time must be after the opening time.');
    if (!Array.isArray(input.questions) || !input.questions.length || input.questions.length > SURVEY_LIMITS.questions) {
      fail(`Add between 1 and ${SURVEY_LIMITS.questions} questions.`);
    }
    const questions = input.questions.map((item,index) => {
      const prompt = typeof item?.prompt === 'string' ? item.prompt.trim() : '';
      if (!prompt || prompt.length > SURVEY_LIMITS.prompt || typeof item?.type !== 'string' || !Object.hasOwn(SURVEY_QUESTION_TYPES,item.type)) {
        fail(`Give question ${index+1} a prompt and a supported answer type.`);
      }
      if (item.type === 'ranked_players' && item.signupRole != null) {
        if (!SURVEY_SIGNUP_ROLES.includes(item.signupRole)) fail(`Choose a valid signup role for question ${index+1}.`);
        return {prompt,type:item.type,signupRole:item.signupRole};
      }
      return {prompt,type:item.type};
    });

    return db.transaction(() => {
      const hasPlayerQuestion = questions.some(question => question.type !== 'text');
      const {season,players} = hasPlayerQuestion ? candidates() : {season:null,players:[]};
      if (hasPlayerQuestion && !season) fail('Player voting requires a season with finalized rosters.',409);
      if (season && season.id !== input.seasonId) fail('The season changed. Reload the survey editor.',409);
      const eligibleIds = new Set();
      questions.forEach((question,index)=>{
        if (question.type === 'text') return;
        const eligible = surveyPlayersForQuestion(question,players);
        const minimum = MIN_SURVEY_PLAYERS[question.type];
        if (eligible.length < minimum) {
          const role = question.signupRole==null?'':` who signed up for Pos ${question.signupRole}`;
          fail(`Question ${index+1} requires at least ${minimum} eligible ${minimum===1?'player':'players'}${role}.`,409);
        }
        eligible.forEach(player=>eligibleIds.add(player.id));
      });
      const id = randomBytes(12).toString('hex');
      db.prepare(`INSERT INTO Surveys (SurveyId,Title,RequireSignIn,Anonymous,OpensAtUtc,ClosesAtUtc,CreatedAtUtc,SeasonName,QuestionsJson,PlayersJson)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id,title,Number(input.requireSignIn),Number(input.anonymous),opensAt,closesAt,now.toISOString(),
          season?.name??null,JSON.stringify(questions),JSON.stringify(players.filter(player=>eligibleIds.has(player.id))));
      audit('Survey Created',`Created survey ${id}`);
      return detail(id,now);
    }).immediate();
  }

  function list(now=new Date()) {
    return db.prepare(`SELECT s.SurveyId,s.Title,s.RequireSignIn,s.Anonymous,s.OpensAtUtc,s.ClosesAtUtc,s.SeasonName,
      (SELECT COUNT(*) FROM SurveyResponses r WHERE r.SurveyId=s.SurveyId) AS ResponseCount
      FROM Surveys s ORDER BY s.CreatedAtUtc DESC,s.rowid DESC`).all().map(row=>({...metadata(row,now),responseCount:row.ResponseCount}));
  }

  function detail(id,now=new Date()) {
    const row = get(id);
    return {...metadata(row,now),questions:JSON.parse(row.QuestionsJson),players:JSON.parse(row.PlayersJson)};
  }

  function deleteOpenSurvey(id,now=new Date()) {
    return db.transaction(() => {
      if (metadata(get(id),now).status !== 'open') fail('Only open surveys can be deleted.',409);
      const {changes} = db.prepare('DELETE FROM SurveyResponses WHERE SurveyId=?').run(id);
      db.prepare('DELETE FROM Surveys WHERE SurveyId=?').run(id);
      audit('Survey Deleted',`Deleted survey ${id} and ${changes} response(s)`);
      return {id,deletedResponses:changes};
    }).immediate();
  }

  function view(id,voter,now=new Date()) {
    const row = get(id), survey = metadata(row,now), key = voterKey(id,voter);
    const hasResponded = Boolean(key && submitted.get(id,key));
    const canRespond = survey.status === 'open' && (!survey.requireSignIn || voter.accountId) && !hasResponded;
    return {...survey,hasResponded,...(canRespond ? {questions:JSON.parse(row.QuestionsJson),players:JSON.parse(row.PlayersJson)} : {})};
  }

  function submit(id,voter,input,now=new Date()) {
    return db.transaction(() => {
      const row = get(id), survey = metadata(row,now);
      if (survey.status !== 'open') fail('This survey is outside its response period.',409);
      if (survey.requireSignIn && !voter.accountId) fail('Sign in with Steam to respond.',401);
      const key = voterKey(id,voter);
      if (!key) fail('Reload the survey with cookies enabled before submitting.',409);
      if (submitted.get(id,key)) fail('Your response has already been recorded.',409);
      let answers;
      try {answers = validateSurveyAnswers(JSON.parse(row.QuestionsJson),JSON.parse(row.PlayersJson),input.answers);}
      catch (error) {fail(error.message);}
      let name = null;
      if (!survey.anonymous) {
        if (voter.accountId) name=(playerName.get(voter.accountId)?.name || voter.displayName || `Player ${voter.accountId}`).slice(0,SURVEY_LIMITS.name);
        else {
          name = typeof input.name === 'string' ? input.name.trim() : '';
          if (!name || name.length > SURVEY_LIMITS.name) fail(`Enter a name of up to ${SURVEY_LIMITS.name} characters.`);
        }
      }
      db.prepare('INSERT INTO SurveyResponses (SurveyId,VoterKey,RespondentName,SubmittedAtUtc,AnswersJson) VALUES (?,?,?,?,?)')
        .run(id,key,name,now.toISOString(),JSON.stringify(answers));
    }).immediate();
  }

  function results(id,before=null,now=new Date()) {
    const survey = detail(id,now);
    const tallies = survey.players.length ? db.prepare(`WITH votes AS (
      SELECT CAST(a.key AS INTEGER) AS question,a.value AS player,1 AS place
      FROM SurveyResponses r,json_each(r.AnswersJson) a WHERE r.SurveyId=@id AND a.type='integer'
      UNION ALL
      SELECT CAST(a.key AS INTEGER),p.value,CAST(p.key AS INTEGER)+1
      FROM SurveyResponses r,json_each(r.AnswersJson) a,json_each(CASE WHEN a.type='array' THEN a.value ELSE '[]' END) p
      WHERE r.SurveyId=@id
    ) SELECT question,player,place,COUNT(*) AS votes FROM votes GROUP BY question,player,place`).all({id}) : [];
    const rankings = survey.questions.map(({type},index) => {
      if (type === 'text') return null;
      const players = new Map();
      for (const entry of tallies.filter(row=>row.question===index)) {
        const score = players.get(entry.player) || {playerId:entry.player,points:0,placements:[0,0,0]};
        score.placements[entry.place-1] = entry.votes;
        score.points += entry.votes * (type === 'player' ? 1 : RANKED_VOTE_POINTS[entry.place-1]);
        players.set(entry.player,score);
      }
      let rank = 0;
      const sorted = [...players.values()].sort((a,b)=> b.points-a.points || a.playerId-b.playerId);
      return sorted.map((row,index)=>{
        if (row.points !== sorted[index-1]?.points) rank=index+1;
        return {...row,rank};
      });
    });
    const rows = db.prepare(`SELECT ResponseId,RespondentName,SubmittedAtUtc,AnswersJson FROM SurveyResponses
      WHERE SurveyId=@id AND (@before IS NULL OR ResponseId<@before) ORDER BY ResponseId DESC LIMIT 26`).all({id,before});
    return {survey,total:count.get(id),rankings,nextBefore:rows.length>PAGE_SIZE?rows[PAGE_SIZE-1].ResponseId:null,
      responses:rows.slice(0,PAGE_SIZE).map(row=>({id:row.ResponseId,name:row.RespondentName,submittedAt:row.SubmittedAtUtc,answers:JSON.parse(row.AnswersJson)}))};
  }

  return {candidates,create,list,detail,deleteOpenSurvey,view,submit,results};
}
