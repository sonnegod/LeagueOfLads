import {RANKED_VOTE_POINTS} from '../../../shared/surveys.js';

const placements = ['1st','2nd','3rd'];

function PlacementCounts({rankings,players,question}) {
  return <details className="survey-question-details">
    <summary>Placement counts</summary>
    <div className="survey-table-scroll"><table aria-label={`${question.prompt} placement counts`}>
      <thead><tr><th scope="col">Rank</th><th scope="col">Player</th>
        {placements.map(place=><th scope="col" key={place}>{place}</th>)}<th scope="col">Points</th></tr></thead>
      <tbody>{rankings.map(row=><tr key={row.playerId}>
        <td>{row.rank}</td><td>{players.get(row.playerId)}</td>
        {row.placements.map((votes,index)=><td key={index}>{votes}</td>)}<td><strong>{row.points}</strong></td>
      </tr>)}</tbody>
    </table></div>
  </details>;
}

function PlayerVoteChart({question,rankings,players,total}) {
  const ranked = question.type==='ranked_players';
  const max = total * (ranked ? RANKED_VOTE_POINTS[0] : 1);
  const unit = ranked ? 'point' : 'vote';
  if (!rankings.length) return <p className="survey-meta">No votes yet.</p>;

  return <>
    <div className="survey-chart-guide">
      {ranked&&<ul className="survey-vote-legend" aria-label="Points per vote">
        {placements.map((place,index)=><li key={place}>
          <span className={`survey-vote-swatch place-${index+1}`} aria-hidden="true"/>
          {place} · {RANKED_VOTE_POINTS[index]} {RANKED_VOTE_POINTS[index]===1?'point':'points'}
        </li>)}
      </ul>}
      <span className="survey-meta">Scale 0–{max} {max===1?unit:`${unit}s`}</span>
    </div>
    <ol className="survey-vote-chart" aria-label={`${question.prompt} ranked by ${unit}s`}>
      {rankings.map(row=>{
        const segments = ranked ? row.placements.map((votes,index)=>votes*RANKED_VOTE_POINTS[index]) : [row.points];
        return <li key={row.playerId}>
          <div className="survey-vote-label">
            <span className="survey-vote-rank">#{row.rank}</span>
            <strong>{players.get(row.playerId)}</strong>
            <span className="survey-vote-total">{row.points} {row.points===1?unit:`${unit}s`}</span>
          </div>
          <div className="survey-vote-track" aria-hidden="true">
            {segments.map((points,index)=>points>0&&<span key={index} className={`place-${index+1}`}
              style={{width:`${100*points/max}%`}} title={ranked?`${placements[index]} place · ${row.placements[index]} votes · ${points} points`:undefined}/>)}
          </div>
        </li>;
      })}
    </ol>
    {ranked&&<PlacementCounts question={question} rankings={rankings} players={players}/>}
  </>;
}

function TextAnswerList({index,responses,total}) {
  if (!responses.length) return <p className="survey-meta">No answers yet.</p>;
  return <details className="survey-question-details">
    <summary>{responses.length} of {total} {total===1?'answer':'answers'} on this page</summary>
    <ul className="survey-text-answers">{responses.map(row=><li key={row.id}>{row.answers[index]}</li>)}</ul>
  </details>;
}

export default function SurveyQuestionBreakdown({question,index,rankings,players,responses,total}) {
  return <section className="ui-panel survey-panel" aria-labelledby={`survey-breakdown-${index}`}>
    <h3 id={`survey-breakdown-${index}`}>{question.prompt}</h3>
    {question.signupRole!=null&&<p className="survey-meta">Signup Pos {question.signupRole}</p>}
    {question.type==='text' ? <TextAnswerList index={index} responses={responses} total={total}/>
      : <PlayerVoteChart question={question} rankings={rankings} players={players} total={total}/>}
  </section>;
}
