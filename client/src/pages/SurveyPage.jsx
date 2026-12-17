import {useEffect,useState} from 'react';
import {useParams} from 'react-router-dom';
import SurveyForm from '../components/SurveyForm';
import {postSurveyJson,surveyDate,surveyRequest} from '../utils/surveyApi';

export default function SurveyPage() {
  const {surveyId} = useParams();
  const [state,setState] = useState(null),[error,setError] = useState(''),[revision,setRevision] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    const url = `/api/surveys/${encodeURIComponent(surveyId)}`;
    surveyRequest(url,{signal:controller.signal}).then(data=>{
      if (!controller.signal.aborted) {setState({surveyId,...data});setError('');}
    }).catch(err=>{if(!controller.signal.aborted)setError(err.message);});
    return ()=>controller.abort();
  },[surveyId,revision]);

  const data = state?.surveyId===surveyId ? state : null;
  const survey = data?.survey;
  const signIn = `/api/auth/steam?returnTo=${encodeURIComponent(`/surveys/${surveyId}`)}`;
  return <main className="ui-page survey-page"><section className="ui-panel survey-panel">
    {error&&<p className="survey-error" role="alert">{error}</p>}
    {!survey&&!error&&<p role="status">Loading survey…</p>}
    {survey&&<>
      <header className="survey-page-header"><h1>{survey.title}</h1>
        <p>{survey.seasonName&&`${survey.seasonName} · `}{survey.anonymous?'Anonymous responses':'Names are visible to league admins'}</p>
      </header>
      {survey.hasResponded ? <p className="survey-feedback">Your response has been submitted.</p>
        :survey.status==='upcoming' ? <><p>Opens {surveyDate(survey.opensAt)}.</p>
          <button type="button" onClick={()=>setRevision(value=>value+1)}>Refresh</button></>
        :survey.status==='closed' ? <p>This survey closed {surveyDate(survey.closesAt)}.</p>
        :survey.requireSignIn&&!data.signedIn ? <><p>Sign in with Steam to respond. Closes {surveyDate(survey.closesAt)}.</p>
          <a className="survey-sign-in" href={signIn}>Sign in with Steam</a></>
        :<><p className="survey-meta">Closes {surveyDate(survey.closesAt)}.</p>
          <SurveyForm key={surveyId} survey={survey} signedIn={data.signedIn}
            onSubmit={body=>surveyRequest(`/api/surveys/${encodeURIComponent(surveyId)}/responses`,postSurveyJson(body))}/></>}
    </>}
  </section></main>;
}
