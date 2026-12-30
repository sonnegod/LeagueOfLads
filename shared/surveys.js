export const SURVEY_QUESTION_TYPES = {
  text: 'Text answer',
  player: 'Player pick',
  ranked_players: 'Ranked player vote',
};
export const RANKED_VOTE_POINTS = [3, 2, 1];
export const SURVEY_SIGNUP_ROLES = [1, 2, 3, 4, 5];
export const MIN_SURVEY_PLAYERS = {text:0,player:1,ranked_players:RANKED_VOTE_POINTS.length};
export const SURVEY_LIMITS = {title:100, questions:20, prompt:300, answer:2000, name:80};

export function surveyPlayersForQuestion(question,players) {
  const role = question.type === 'ranked_players' ? question.signupRole : null;
  return players.filter(player=>!player.excluded && (role == null || player.signupRole === role));
}

export function validateSurveyAnswers(questions, players, answers) {
  if (!Array.isArray(answers) || answers.length !== questions.length) {
    throw new Error('Answer each question before submitting.');
  }
  return questions.map((question, index) => {
    const {type,signupRole} = question;
    const value = answers[index];
    if (type === 'text') {
      const answer = typeof value === 'string' ? value.trim() : '';
      if (!answer || answer.length > SURVEY_LIMITS.answer) {
        throw new Error(`Enter a text answer for question ${index + 1} of up to ${SURVEY_LIMITS.answer} characters.`);
      }
      return answer;
    }
    const candidates = new Set(surveyPlayersForQuestion(question,players).map(player => player.id));
    const picks = type === 'player' ? [value] : value;
    const count = MIN_SURVEY_PLAYERS[type];
    if (!Array.isArray(picks) || picks.length !== count || new Set(picks).size !== count || !picks.every(id => candidates.has(id))) {
      const role = signupRole==null?'':` who signed up for Pos ${signupRole}`;
      throw new Error(count === 1 ? `Choose an eligible player for question ${index + 1}.` : `Choose three different players${role} for question ${index + 1}.`);
    }
    return type === 'player' ? picks[0] : picks;
  });
}
