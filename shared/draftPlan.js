export const emptyDraftPlan = () => ({ version: 1, goals: '', notes: '', targets: [], pools: {} });
export const DRAFT_PLAN_PHASES = { early: 'Early', middle: 'Middle', late: 'Late' };
export const DRAFT_PLAN_SECTIONS = Object.fromEntries(['pick', 'ban'].flatMap(kind =>
  Object.entries(DRAFT_PLAN_PHASES).map(([phase, label]) => [`${kind}-${phase}`, `${kind === 'pick' ? 'Picks' : 'Bans'} · ${label}`])
));
// Saved backup targets from older plans remain available as early picks.
export const draftTargetSection = row => row.kind === 'backup' ? 'pick-early' : `${row.kind}-${row.phase || 'early'}`;
const validId = value => Number.isSafeInteger(value) && value > 0;
const text = (value, max) => typeof value === 'string' && value.length <= max;

export function placeDraftTarget(plan, config, heroId, section, { playerId = null, beforeHeroId } = {}) {
  if (section === 'pick' || section === 'ban') section += '-early';
  if (!validId(heroId) || !Object.hasOwn(DRAFT_PLAN_SECTIONS, section)) throw new Error('Choose a valid hero and plan section.');
  if (heroId === beforeHeroId) return plan;
  const old = plan.targets.find(row => row.heroId === heroId);
  const candidate = playerId ?? old?.playerId ?? null;
  const [kind, phase] = section.split('-');
  const lineup = config.lineups[kind === 'ban' ? 'opponent' : 'our'];
  const target = { heroId, kind, ...(phase ? { phase } : {}), playerId: lineup.some(p => p.id === candidate) ? candidate : null, note: old?.note || '' };
  if (old && draftTargetSection(old) === section && beforeHeroId === undefined) return { ...plan, targets: plan.targets.map(row => row.heroId === heroId ? target : row) };
  const targets = plan.targets.filter(row => row.heroId !== heroId);
  const before = targets.findIndex(row => row.heroId === beforeHeroId && draftTargetSection(row) === section);
  targets.splice(before < 0 ? targets.length : before, 0, target);
  return { ...plan, targets };
}

export function validateDraftPlan(plan, config) {
  if (plan === undefined) return;
  const own = new Set(config.lineups.our.map(p => p.id)), enemy = new Set(config.lineups.opponent.map(p => p.id));
  if (!plan || plan.version !== 1 || !text(plan.goals, 2000) || !text(plan.notes, 4000)
    || !Array.isArray(plan.targets) || plan.targets.length > 30 || !plan.pools || typeof plan.pools !== 'object' || Array.isArray(plan.pools)) throw new Error('Invalid preparation plan.');
  const heroes = new Set();
  for (const row of plan.targets) {
    if (!row || !validId(row.heroId) || heroes.has(row.heroId) || !['ban', 'pick', 'backup'].includes(row.kind)
      || row.phase !== undefined && (row.kind === 'backup' || !Object.hasOwn(DRAFT_PLAN_PHASES, row.phase))
      || !text(row.note, 300) || row.playerId != null && !(row.kind === 'ban' ? enemy : own).has(row.playerId)) throw new Error('Choose unique plan heroes and players from the selected lineups.');
    heroes.add(row.heroId);
  }
  for (const [id, pool] of Object.entries(plan.pools)) {
    if (!own.has(Number(id)) || !pool || !['include', 'exclude'].every(key => Array.isArray(pool[key]) && pool[key].length <= 30
      && pool[key].every(validId) && new Set(pool[key]).size === pool[key].length)
      || pool.include.some(hero => pool.exclude.includes(hero))) throw new Error('Pool changes must use your selected players and unique heroes.');
  }
}

export function applyDraftPlan(data, config, plan) {
  if (!plan) return data;
  const players = { ...data.players };
  for (const player of config.lineups.our) {
    const pool = plan.pools[player.id];
    if (pool) players[player.id] = { ...players[player.id], confirmedHeroes: pool.include, excludedHeroes: pool.exclude };
  }
  return { ...data, players };
}

export function planBrief(data, config, plan) {
  const names = new Map(data.heroes.map(h => [h.id, h.name]));
  const lines = [`**${data.teams[config.ourTeam].name} vs ${data.teams[config.opponentTeam].name}**`,
    config.firstPick ? 'Our team: first pick' : 'Our team: second pick'];
  if (plan.goals.trim()) lines.push('', `Plan: ${plan.goals.trim()}`);
  for (const [kind, label] of Object.entries(DRAFT_PLAN_SECTIONS)) {
    const rows = plan.targets.filter(row => draftTargetSection(row) === kind);
    if (rows.length) lines.push('', `${label}:`, ...rows.map(row => `- ${names.get(row.heroId) || row.heroId}${row.playerId ? ` · ${data.players[row.playerId]?.name || row.playerId}` : ''}${row.note ? ` — ${row.note}` : ''}`));
  }
  if (plan.notes.trim()) lines.push('', `Notes: ${plan.notes.trim()}`);
  return lines.join('\n');
}
