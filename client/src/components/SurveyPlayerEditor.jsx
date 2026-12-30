import {useEffect,useState} from 'react';
import {MIN_SURVEY_PLAYERS,SURVEY_LIMITS,SURVEY_SIGNUP_ROLES,surveyPlayersForQuestion} from '../../../shared/surveys.js';
import {postSurveyJson,surveyRequest} from '../utils/surveyApi';

export default function SurveyPlayerEditor({url,playerPool,onSaved,onCancel}) {
  const [survey,setSurvey]=useState(null);
  const [edits,setEdits]=useState({});
  const [search,setSearch]=useState('');
  const [filter,setFilter]=useState('all');
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);

  useEffect(()=>{
    const controller=new AbortController();
    surveyRequest(url,{signal:controller.signal}).then(({survey})=>{
      if (!controller.signal.aborted) setSurvey(survey);
    }).catch(err=>{if(!controller.signal.aborted)setError(err.message);});
    return ()=>controller.abort();
  },[url]);

  if (!survey) return error?<p role="alert" className="survey-error">{error}</p>:<p role="status">Loading players…</p>;
  const roster=playerPool?.season?.name===survey.seasonName?playerPool.players:[];
  const saved=new Map(survey.players.map(player=>[player.id,player]));
  const players=[...survey.players,...roster.filter(player=>!saved.has(player.id)).map(player=>({...player,excluded:true}))]
    .sort((a,b)=>a.name.localeCompare(b.name));
  const current=player=>edits[player.id]||player;
  const changes=Object.values(edits);
  const questions=survey.questions.filter(question=>question.type!=='text');
  const updated=players.map(current);
  const missing=questions.find(q=>surveyPlayersForQuestion(q,updated).length<MIN_SURVEY_PLAYERS[q.type]);
  const query=search.trim().toLowerCase();
  const visible=players.filter(player=>{
    if (filter==='changed'&&!edits[player.id]) return false;
    if (filter==='excluded'&&!player.excluded) return false;
    return [player.name,player.team,player.id].some(value=>String(value??'').toLowerCase().includes(query));
  });

  function edit(original,patch) {
    const next={...current(original),...patch};
    const changed=next.name!==original.name||(next.signupRole??null)!==(original.signupRole??null)||Boolean(next.excluded)!==Boolean(original.excluded);
    const draft={...edits};
    if (changed&&(saved.has(original.id)||!next.excluded)) draft[original.id]=next;
    else delete draft[original.id];
    setEdits(draft);
    setError('');
  }

  async function save() {
    if (saving||missing||!changes.length) return;
    setSaving(true);
    setError('');
    try {
      const payload={revision:survey.playerRevision,changes:changes.map(({id,name,signupRole,excluded})=>({
        id,name:name===saved.get(id)?.name?undefined:name,signupRole:signupRole??null,excluded:Boolean(excluded),
      }))};
      const result=await surveyRequest(`${url}/players`,{...postSurveyJson(payload),method:'PATCH'});
      onSaved(result.survey);
    } catch (err) {setError(err.message);setSaving(false);}
  }

  return <section className="survey-player-editor" aria-label="Edit survey players">
    <p className="survey-meta">Changes apply to this survey only. When each position has one ranked question, existing votes follow the player to their corrected position and keep their original points.</p>
    <div className="survey-actions">
      <input type="search" aria-label="Find survey players" placeholder="Player, team or account ID"
        value={search} onChange={event=>setSearch(event.target.value)}/>
      <select aria-label="Filter survey players" value={filter} onChange={event=>{setFilter(event.target.value);setSearch('');}}>
        <option value="all">All players</option>
        <option value="excluded">Initially excluded</option>
        <option value="changed">Changed players ({changes.length})</option>
      </select>
    </div>
    <div className="survey-player-rows">
      {!visible.length&&<p className="survey-meta">No matching players.</p>}
      {visible.map(original=>{
        const player=current(original);
        const eligible=questions.some(q=>surveyPlayersForQuestion(q,[player]).length);
        return <div className="survey-player-row" key={player.id} role="group" aria-label={original.name} data-changed={Boolean(edits[player.id])}>
          <div><strong>{original.name}</strong><small>{player.team} · {player.id}</small>
            {player.excluded?<small className="survey-player-out">Excluded</small>
              :!eligible?<small className="survey-player-out">No matching question</small>
              :edits[player.id]&&<small className="survey-player-in">Included</small>}
          </div>
          <label className="survey-field">Ballot name
            <input value={player.name} maxLength={SURVEY_LIMITS.name} disabled={saving||player.excluded}
              onChange={event=>edit(original,{name:event.target.value})}/>
          </label>
          <label className="survey-field">Position
            <select value={player.signupRole??''} disabled={saving}
              onChange={event=>edit(original,{signupRole:Number(event.target.value)||null,excluded:false})}>
              <option value="">Unassigned</option>
              {SURVEY_SIGNUP_ROLES.map(role=><option value={role} key={role}>Pos {role}</option>)}
            </select>
          </label>
          <button type="button" disabled={saving} onClick={()=>edit(original,{excluded:!player.excluded})}>
            {player.excluded?'Include':'Remove'}
          </button>
        </div>;
      })}
    </div>
    {missing&&<p className="survey-error" role="alert">“{missing.prompt}” needs at least {MIN_SURVEY_PLAYERS[missing.type]} eligible {missing.type==='player'?'player':'players'}.</p>}
    {error&&<p className="survey-error" role="alert">{error}</p>}
    <div className="survey-actions">
      <button type="button" className="ui-button-primary" disabled={saving||!changes.length||Boolean(missing)}
        onClick={save}>{saving?'Saving…':`Save changes (${changes.length})`}</button>
      <button type="button" disabled={saving} onClick={onCancel}>Cancel</button>
    </div>
  </section>;
}
