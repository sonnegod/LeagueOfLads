import {useId,useState} from 'react';
import Select from 'react-select';
import {RANKED_VOTE_POINTS,SURVEY_LIMITS,surveyPlayersForQuestion,validateSurveyAnswers} from '../../../shared/surveys.js';
import {surveyPlayerLabel} from '../utils/surveyApi';
import './Surveys.css';

const places = ['1st place','2nd place','3rd place'];
const pickerStyles = {
  control:base=>({...base,background:'var(--surface)',borderColor:'var(--border)',minHeight:42}),
  input:base=>({...base,color:'var(--text)'}),
  singleValue:base=>({...base,color:'var(--text)'}),
  placeholder:base=>({...base,color:'var(--muted-text)'}),
  menu:base=>({...base,background:'var(--surface)',border:'1px solid var(--border)',zIndex:5}),
  option:(base,state)=>({...base,background:state.isFocused?'#26384f':'transparent',color:state.isDisabled?'var(--muted-text)':'var(--text)'}),
};

function PlayerPicker({id,options,value,exclude=[],disabled,onChange}) {
  return <Select inputId={id} instanceId={id} options={options} styles={pickerStyles} isDisabled={disabled} isClearable
    value={options.find(option=>option.value===value)||null} isOptionDisabled={option=>exclude.includes(option.value)}
    onChange={option=>onChange(option?.value??null)} placeholder="Search for a player"/>;
}

export default function SurveyForm({survey,signedIn,preview=false,onSubmit}) {
  const formId = useId();
  const [answers,setAnswers] = useState(()=>survey.questions.map(question=>question.type==='ranked_players'?[null,null,null]:null));
  const [name,setName] = useState(''),[error,setError] = useState(''),[busy,setBusy] = useState(false),[complete,setComplete] = useState(false);
  const needsName = !survey.anonymous && !signedIn;
  const setAnswer = (index,value)=>setAnswers(current=>current.map((item,position)=>position===index?value:item));

  async function submit(event) {
    event.preventDefault();
    if (busy || complete) return;
    setError('');
    try {
      if (needsName && !name.trim()) throw new Error('Enter your name.');
      const validated = validateSurveyAnswers(survey.questions,survey.players,answers);
      setBusy(true);
      await onSubmit?.({answers:validated,...(needsName?{name:name.trim()}:{})});
      setComplete(true);
    } catch (err) {setError(err.message);}
    finally {setBusy(false);}
  }

  if (complete) return <div className="survey-feedback" role="status">
    {preview ? 'Test response complete. Preview responses are discarded.' : 'Thanks. Your response has been submitted.'}
  </div>;

  return <form className="survey-form" onSubmit={submit}>
    {needsName&&<label className="survey-field">Your name<input required maxLength={SURVEY_LIMITS.name}
      autoComplete="name" value={name} disabled={busy} onChange={event=>setName(event.target.value)}/></label>}
    {survey.questions.map((question,index)=>{
      const id = `${formId}-${index}`;
      const answer = answers[index];
      const options = question.type==='text'?[]:surveyPlayersForQuestion(question,survey.players)
        .map(player=>({value:player.id,label:surveyPlayerLabel(player)}));
      return <fieldset key={id} className="survey-question" disabled={busy}>
        <legend>{index+1}. {question.prompt}</legend>
        {question.type==='ranked_players'&&question.signupRole!=null&&<p className="survey-meta survey-role-message">Signup Pos {question.signupRole} players</p>}
        {question.type==='text'&&<textarea rows={3} required maxLength={SURVEY_LIMITS.answer} aria-label={question.prompt}
          value={answer??''} onChange={event=>setAnswer(index,event.target.value)}/>}
        {question.type==='player'&&<><label className="survey-control-label" htmlFor={id}>Player</label>
          <PlayerPicker id={id} options={options} value={answer} disabled={busy} onChange={value=>setAnswer(index,value)}/></>}
        {question.type==='ranked_players'&&<div className="survey-ranked-picks">{RANKED_VOTE_POINTS.map((points,rank)=>{
          const pickId = `${id}-${rank}`;
          return <div key={pickId} className="survey-field">
            <label htmlFor={pickId}>{places[rank]} <small>· {points} {points===1?'point':'points'}</small></label>
            <PlayerPicker id={pickId} options={options} value={answer[rank]} disabled={busy}
              exclude={answer.filter((_,position)=>position!==rank)} onChange={value=>setAnswer(index,answer.map((pick,position)=>position===rank?value:pick))}/>
          </div>;
        })}</div>}
      </fieldset>;
    })}
    {error&&<p className="survey-error" role="alert">{error}</p>}
    <div className="survey-actions"><button className="ui-button-primary" disabled={busy}>
      {busy?'Submitting…':preview?'Submit test response':'Submit response'}</button></div>
  </form>;
}
