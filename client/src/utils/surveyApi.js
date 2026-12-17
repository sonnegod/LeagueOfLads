const date = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium',timeStyle:'short'});

export function surveyDate(value) {
  return `${date.format(new Date(value))} NY`;
}

export function surveyPlayerLabel(player) {
  return player.team ? `${player.name} · ${player.team}` : player.name;
}

export async function surveyRequest(url,options) {
  const response = await fetch(url,options);
  const data = await response.json().catch(()=>null);
  if (!response.ok || !data) throw new Error(data?.error || 'Survey request failed.');
  return data;
}

export function postSurveyJson(body) {
  return {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
}
