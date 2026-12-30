import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {MIN_SURVEY_PLAYERS,SURVEY_LIMITS,SURVEY_QUESTION_TYPES,SURVEY_SIGNUP_ROLES,
  surveyPlayersForQuestion} from '../../../shared/surveys.js';
import {postSurveyJson,surveyDate,surveyPlayerLabel,surveyRequest} from '../utils/surveyApi';
import SurveyForm from './SurveyForm';
import SurveyPlayerEditor from './SurveyPlayerEditor';
import SurveyQuestionBreakdown from './SurveyQuestionBreakdown';

const endpoint = '/api/admin/surveys';
const newSurvey = () => ({title:'',opensAt:'',closesAt:'',requireSignIn:true,anonymous:true,questions:[{key:0,prompt:'',type:'text'}]});
const statusLabel = {upcoming:'Scheduled',open:'Open',closed:'Closed'};
const responseCount = count => `${count} ${count===1?'response':'responses'}`;

function SurveyList({surveys,playerPool,onPreview,onDeleted,onUpdated}) {
  const [editing,setEditing] = useState(null);
  const [notice,setNotice] = useState('');
  const [deleting,setDeleting] = useState(null),[error,setError] = useState('');
  async function deleteSurvey(survey) {
    if (deleting || !window.confirm(`Permanently delete “${survey.title}” and all its responses? The survey link will stop working. This cannot be undone.`)) return;
    setDeleting(survey.id);setNotice('');setError('');
    try {
      const {deletedResponses} = await surveyRequest(`${endpoint}/${survey.id}`,{method:'DELETE'});
      onDeleted(survey.id);
      setNotice(`Deleted “${survey.title}” and ${responseCount(deletedResponses)}.`);
    } catch (err) {setError(err.message);}
    finally {setDeleting(null);}
  }
  async function copyLink(id) {
    try {
      await navigator.clipboard.writeText(new URL(`/surveys/${id}`,window.location.origin).href);
      setNotice('Survey link copied.');
    } catch {setNotice('Clipboard is unavailable. Open the survey to copy its address.');}
  }
  return <section className="ui-panel survey-panel">
    <h2>Saved surveys</h2>
    {error&&<p className="survey-error" role="alert">{error}</p>}
    {notice&&<p className="survey-feedback" role="status">{notice}</p>}
    {!surveys.length?<p>No surveys yet.</p>:<ul className="survey-list">{surveys.map(survey=><li key={survey.id}>
      <div><strong>{survey.title}</strong><small>{statusLabel[survey.status]} · {responseCount(survey.responseCount)}</small>
        <small>{surveyDate(survey.opensAt)} – {surveyDate(survey.closesAt)}</small></div>
      <div className="survey-actions">
        {survey.status==='open'&&survey.hasPlayers&&<button type="button" aria-expanded={editing===survey.id}
          onClick={()=>{setNotice('');setEditing(editing===survey.id?null:survey.id);}}>Edit players</button>}
        <button type="button" onClick={()=>onPreview(survey.id)} aria-label={`Preview ${survey.title}`}>Preview</button>
        <Link className="survey-link-button" to={`/surveys/${survey.id}`}>Open survey</Link>
        <button type="button" onClick={()=>copyLink(survey.id)} aria-label={`Copy link for ${survey.title}`}>Copy link</button>
        {survey.status==='open'&&<button type="button" className="ui-button-danger" disabled={Boolean(deleting)}
          onClick={()=>deleteSurvey(survey)} aria-label={`Delete ${survey.title}`}>{deleting===survey.id?'Deleting…':'Delete'}</button>}
      </div>
      {editing===survey.id&&<SurveyPlayerEditor url={`${endpoint}/${survey.id}`} playerPool={playerPool}
        onCancel={()=>setEditing(null)} onSaved={updated=>{
          onUpdated(updated);
          setEditing(null);
          setNotice(`Saved player changes for “${updated.title}”.`);
        }}/>}
    </li>)}</ul>}
  </section>;
}

export default function AdminSurveys() {
  const [draft,setDraft] = useState(newSurvey),[surveys,setSurveys] = useState(null),[playerPool,setPlayerPool] = useState(null);
  const [preview,setPreview] = useState(null),[busy,setBusy] = useState(false),[error,setError] = useState(''),[notice,setNotice] = useState('');
  const nextKey = useRef(1), nextPreview = useRef(0), previewHeading = useRef(null);
  useEffect(()=>{
    const controller = new AbortController(), options={signal:controller.signal};
    Promise.all([surveyRequest(endpoint,options),surveyRequest(`${endpoint}/players`,options)]).then(([list,pool])=>{
      if (!controller.signal.aborted) {setSurveys(list.surveys);setPlayerPool(pool);}
    }).catch(err=>{if(!controller.signal.aborted)setError(err.message);});
    return ()=>controller.abort();
  },[]);
  useEffect(()=>{if(preview)previewHeading.current?.focus();},[preview]);

  const setField = (key,value)=>setDraft(current=>({...current,[key]:value}));
  const setQuestion = (key,field,value)=>setDraft(current=>({...current,questions:current.questions
    .map(question=>question.key===key?{...question,[field]:value}:question)}));
  const hasPlayerQuestion = draft.questions.some(question=>question.type!=='text');
  const players = playerPool?.players??[];
  const poolSize = players.length;
  const missingPlayers = draft.questions.some(question=>surveyPlayersForQuestion(question,players).length<MIN_SURVEY_PLAYERS[question.type]);

  function previewDraft() {
    setError('');
    if (draft.questions.some(question=>!question.prompt.trim())) {setError('Enter a prompt for each question before previewing.');return;}
    if (missingPlayers) return;
    setPreview({...draft,title:draft.title.trim()||'Untitled survey',players:hasPlayerQuestion?playerPool.players:[],version:++nextPreview.current});
  }

  async function previewSaved(id) {
    const version = ++nextPreview.current;
    setError('');
    try {
      const {survey} = await surveyRequest(`${endpoint}/${id}`);
      if (version===nextPreview.current) setPreview({...survey,version});
    } catch (err) {if (version===nextPreview.current) setError(err.message);}
  }

  function removeDeletedSurvey(id) {
    nextPreview.current++;
    setSurveys(current=>current.filter(survey=>survey.id!==id));
    setPreview(current=>current?.id===id?null:current);
    setNotice('');
  }

  async function save(event) {
    event.preventDefault();
    if (busy || missingPlayers) return;
    setBusy(true);setError('');setNotice('');
    try {
      const {survey} = await surveyRequest(endpoint,postSurveyJson({...draft,seasonId:playerPool?.season?.id}));
      setSurveys(current=>[{...survey,hasPlayers:survey.players.length>0,responseCount:0},...(current||[])]);
      setDraft(newSurvey());setPreview(null);setNotice('Survey created. Share its link from Saved surveys.');
    } catch (err) {setError(err.message);}
    finally {setBusy(false);}
  }

  return <div className="survey-workspace">
    <section className="ui-panel survey-panel" aria-labelledby="create-survey-heading">
      <h2 id="create-survey-heading">Create a survey</h2>
      <form className="survey-form" onSubmit={save}>
        <label className="survey-field">Survey name<input required maxLength={SURVEY_LIMITS.title}
          value={draft.title} disabled={busy} onChange={event=>setField('title',event.target.value)}/></label>
        <div className="survey-grid">
          <label className="survey-field">Opens (New York time)<input type="datetime-local" required value={draft.opensAt}
            disabled={busy} onChange={event=>setField('opensAt',event.target.value)}/></label>
          <label className="survey-field">Closes (New York time)<input type="datetime-local" required value={draft.closesAt}
            disabled={busy} onChange={event=>setField('closesAt',event.target.value)}/></label>
        </div>
        <div className="survey-grid survey-settings">
          <label><input type="checkbox" checked={draft.requireSignIn} disabled={busy}
            onChange={event=>setField('requireSignIn',event.target.checked)}/> Require Steam sign-in</label>
          <label><input type="checkbox" checked={draft.anonymous} disabled={busy}
            onChange={event=>setField('anonymous',event.target.checked)}/> Anonymous responses</label>
        </div>
        {!draft.anonymous&&<p className="survey-meta">{draft.requireSignIn?'Responses show the signed-in player’s name.'
          :'Signed-in players use their profile name. Guests enter a name.'}</p>}
        <div className="survey-form">
          <h3>Questions</h3>
          {draft.questions.map((question,index)=><fieldset className="survey-question" key={question.key} disabled={busy}>
            <legend>Question {index+1}</legend>
            <div className={`survey-editor-question${question.type==='ranked_players'?' has-signup-role':''}`}>
              <label className="survey-field">Prompt<input required maxLength={SURVEY_LIMITS.prompt}
                value={question.prompt} onChange={event=>setQuestion(question.key,'prompt',event.target.value)}/></label>
              <label className="survey-field">Answer type<select value={question.type} onChange={event=>setQuestion(question.key,'type',event.target.value)}>
                {Object.entries(SURVEY_QUESTION_TYPES).map(([key,label])=><option value={key} key={key}>{label}</option>)}
              </select></label>
              {question.type==='ranked_players'&&<label className="survey-field">Signup role<select value={question.signupRole??''}
                onChange={event=>setQuestion(question.key,'signupRole',event.target.value===''?null:Number(event.target.value))}>
                <option value="">All roles ({poolSize})</option>
                {SURVEY_SIGNUP_ROLES.map(role=><option key={role} value={role}>Pos {role} ({players.filter(player=>player.signupRole===role).length})</option>)}
              </select></label>}
              <button type="button" disabled={draft.questions.length===1} aria-label={`Remove question ${index+1}`} onClick={()=>setField('questions',draft.questions.filter(item=>item.key!==question.key))}>Remove</button>
            </div>
            {playerPool&&surveyPlayersForQuestion(question,players).length<MIN_SURVEY_PLAYERS[question.type]&&<p className="survey-error survey-role-message">
              {question.type==='ranked_players'?'Ranked voting needs at least three eligible players.':'This question needs at least one eligible player.'}
            </p>}
          </fieldset>)}
        </div>
        {hasPlayerQuestion&&<p className="survey-meta">{playerPool?.season?`${playerPool.season.name} · ${poolSize} eligible players. The player list is saved with the survey.`
          :'Player voting needs a season with finalized rosters.'}</p>}
        {error&&<p className="survey-error" role="alert">{error}</p>}
        {notice&&<p className="survey-feedback" role="status">{notice}</p>}
        <div className="survey-actions">
          <button type="button" disabled={busy||draft.questions.length>=SURVEY_LIMITS.questions} onClick={()=>setField('questions',[...draft.questions,{key:nextKey.current++,prompt:'',type:'text'}])}>Add question</button>
          <button type="button" disabled={busy||missingPlayers} onClick={previewDraft}>Preview</button>
          <button className="ui-button-primary" disabled={busy||missingPlayers}>{busy?'Creating…':'Create survey'}</button>
        </div>
      </form>
    </section>
    {preview&&<section className="ui-panel survey-panel" aria-labelledby="survey-preview-heading">
      <div className="survey-heading"><h2 id="survey-preview-heading" tabIndex={-1} ref={previewHeading}>Preview · {preview.title}</h2>
        <button type="button" onClick={()=>setPreview(null)}>Close preview</button></div>
      <p className="survey-meta">{preview.requireSignIn?'Steam sign-in required · ':''}{preview.anonymous?'Anonymous responses':'Named responses'} · Test responses are discarded</p>
      <SurveyForm key={preview.version} survey={preview} signedIn={preview.requireSignIn} preview/>
    </section>}
    {surveys ? <SurveyList surveys={surveys} playerPool={playerPool} onPreview={previewSaved} onDeleted={removeDeletedSurvey}
      onUpdated={survey=>{
        const version=++nextPreview.current;
        setPreview(current=>current?.id===survey.id?{...survey,version}:current);
      }}/> : !error&&<p role="status">Loading surveys…</p>}
  </div>;
}

export function AdminSurveyResponses() {
  const [surveys,setSurveys] = useState(null),[selection,setSelection] = useState(''),[before,setBefore] = useState(null);
  const [result,setResult] = useState(null),[listError,setListError] = useState(''),[resultError,setResultError] = useState('');
  const [revision,refresh] = useState(0);
  const id = surveys?.find(survey=>survey.id===selection)?.id ?? surveys?.[0]?.id;
  const page = result && result.survey.id===id && result.before===before ? result : null;
  useEffect(()=>{
    const controller = new AbortController();
    surveyRequest(endpoint,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted){setSurveys(data.surveys);setListError('');}})
      .catch(err=>{if(!controller.signal.aborted)setListError(err.message);});
    return ()=>controller.abort();
  },[revision]);
  useEffect(()=>{
    if (!id) return;
    const controller = new AbortController();
    surveyRequest(`${endpoint}/${id}/responses${before?`?before=${before}`:''}`,{signal:controller.signal}).then(data=>{
      if(!controller.signal.aborted){setResult({...data,before});setResultError('');}
    }).catch(err=>{if(!controller.signal.aborted)setResultError(err.message);});
    return ()=>controller.abort();
  },[id,before,revision]);
  const players = new Map(page?.survey.players.map(player=>[player.id,surveyPlayerLabel(player)])||[]);
  function answerLabel(row,index,type) {
    const answer = row.answers[index];
    if (type==='text') return answer;
    if (type==='player') return players.get(answer);
    const picks = row.rankedPicks?.[index]??answer.map((playerId,i)=>({playerId,place:i+1,source:index}));
    return picks.map(({playerId,place,source})=>{
      const origin = source===index?'':` (from Pos ${page.survey.questions[source].signupRole})`;
      return `${place}. ${players.get(playerId)}${origin}`;
    }).join('\n')||'No picks after position corrections';
  }

  return <div className="survey-workspace">
    <section className="ui-panel survey-panel">
      <div className="survey-heading"><h2>Survey responses</h2>
        <button type="button" onClick={()=>{setListError('');setResultError('');refresh(value=>value+1);}}>Refresh</button></div>
      {listError&&<p className="survey-error" role="alert">{listError}</p>}
      {!surveys&&!listError&&<p role="status">Loading surveys…</p>}
      {surveys?.length===0&&<p>No surveys yet.</p>}
      {!!surveys?.length&&<label className="survey-field">Survey<select value={id} onChange={event=>{setSelection(event.target.value);setBefore(null);setResultError('');}}>
        {surveys.map(survey=><option key={survey.id} value={survey.id}>{survey.title} · {statusLabel[survey.status]} · {responseCount(survey.responseCount)}</option>)}
      </select></label>}
      {resultError&&<p className="survey-error" role="alert">{resultError}</p>}
      {id&&!page&&!resultError&&<p role="status">Loading responses…</p>}
    </section>
    {page&&<>
      {page.survey.questions.map((question,index)=><SurveyQuestionBreakdown key={index} question={question} index={index}
        rankings={page.rankings[index]} players={players} total={page.total} responses={page.responses}/>)}
      <section className="ui-panel survey-panel">
        <h3>Individual responses <span className="survey-meta">· {responseCount(page.total)}</span></h3>
        {!page.responses.length&&<p>No responses yet.</p>}
        {page.responses.map(row=><details key={row.id} className="survey-response">
          <summary><strong>{row.name||'Anonymous'}</strong> <span>{surveyDate(row.submittedAt)}</span></summary>
          <dl>{page.survey.questions.map(({type,prompt},index)=><div key={index}>
            <dt>{prompt}</dt><dd>{answerLabel(row,index,type)}</dd>
          </div>)}</dl>
        </details>)}
        {(before||page.nextBefore)&&<div className="survey-actions survey-pagination">
          {before&&<button type="button" onClick={()=>setBefore(null)}>Newest responses</button>}
          {page.nextBefore&&<button type="button" onClick={()=>setBefore(page.nextBefore)}>Older responses</button>}
        </div>}
      </section>
    </>}
  </div>;
}
