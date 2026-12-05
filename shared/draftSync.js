// Live co-editing of a saved draft plan. A client sends what it changed since the version it last
// had from the server, as small operations; the server applies them to whatever is current, so two
// people editing different things never overwrite each other. Editing the same thing: last one wins,
// per field (a plan hero, a player's pool notes, the game plan text), never for the whole plan.
// All operations are idempotent, so replaying unsent edits on top of a newer version is safe.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const STATE_KEYS = ['config', 'modelVersion'];
const PLAN_TEXT = ['goals', 'notes'];

// The heroes either side of `heroId` in a list of targets, or null at either end.
const nextHero = (targets, heroId) => targets[targets.findIndex(t => t.heroId === heroId) + 1]?.heroId ?? null;
const previousHero = (targets, heroId) => targets[targets.findIndex(t => t.heroId === heroId) - 1]?.heroId ?? null;

export function diffDraft(base, mine) {
  const ops = {};
  if (base.name !== mine.name) ops.name = mine.name;
  const a = base.state, b = mine.state;
  for (const key of STATE_KEYS) if (!same(a[key], b[key])) (ops.state ||= {})[key] = b[key];
  // The practice board and its undo/redo history move together: one shared board.
  if (!same(a.board, b.board) || !same(a.undo || [], b.undo || []) || !same(a.redo || [], b.redo || []))
    ops.board = { board: b.board, undo: b.undo || [], redo: b.redo || [] };
  const pa = a.plan, pb = b.plan;
  if (pb && !same(pa, pb)) {
    if (!pa) ops.plan = { replace: pb };
    else {
      const plan = {};
      for (const key of PLAN_TEXT) if (pa[key] !== pb[key]) plan[key] = pb[key];
      for (const key of Object.keys(pb)) if (![...PLAN_TEXT, 'targets', 'pools'].includes(key) && !same(pa[key], pb[key])) (plan.other ||= {})[key] = pb[key];
      const before = new Map(pa.targets.map(t => [t.heroId, t])), after = new Set(pb.targets.map(t => t.heroId));
      const removed = pa.targets.filter(t => !after.has(t.heroId)).map(t => t.heroId);
      // Changed in place, or added or moved, with the heroes it now sits between.
      const moved = t => !before.has(t.heroId) || nextHero(pa.targets, t.heroId) !== nextHero(pb.targets, t.heroId);
      const upserts = pb.targets.filter(t => moved(t) || !same(before.get(t.heroId), t))
        .map(t => ({ target: t, moved: moved(t), after: previousHero(pb.targets, t.heroId), before: nextHero(pb.targets, t.heroId) }));
      if (removed.length) plan.removeTargets = removed;
      if (upserts.length) plan.upsertTargets = upserts;
      const pools = {};
      for (const id of new Set([...Object.keys(pa.pools || {}), ...Object.keys(pb.pools || {})]))
        if (!same(pa.pools?.[id], pb.pools?.[id])) pools[id] = pb.pools?.[id] ?? null;
      if (Object.keys(pools).length) plan.pools = pools;
      if (Object.keys(plan).length) ops.plan = plan;
    }
  }
  return Object.keys(ops).length ? ops : null;
}

const fail = () => { throw Object.assign(new Error('Invalid plan change.'), { status: 400 }); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);

// Applies operations to the current draft ({ name, state }) and returns the new one. Shapes are
// checked here only as far as needed to apply them; the full state is validated after.
export function applyDraftOps(current, ops) {
  if (!object(ops)) fail();
  let name = current.name;
  const state = { ...current.state };
  if (ops.name !== undefined) { if (typeof ops.name !== 'string') fail(); name = ops.name; }
  if (ops.state !== undefined) {
    if (!object(ops.state)) fail();
    for (const key of STATE_KEYS) if (Object.hasOwn(ops.state, key)) state[key] = ops.state[key];
  }
  if (ops.board !== undefined) {
    if (!object(ops.board) || !Array.isArray(ops.board.board) || !Array.isArray(ops.board.undo) || !Array.isArray(ops.board.redo)) fail();
    Object.assign(state, { board: ops.board.board, undo: ops.board.undo, redo: ops.board.redo });
  }
  if (ops.plan !== undefined) {
    const p = ops.plan;
    if (!object(p)) fail();
    if (p.replace !== undefined) state.plan = p.replace;
    else {
      if (!state.plan) fail();
      const plan = { ...state.plan };
      for (const key of PLAN_TEXT) if (Object.hasOwn(p, key)) plan[key] = p[key];
      if (p.other !== undefined) { if (!object(p.other)) fail(); for (const [key, value] of Object.entries(p.other)) if (!['targets', 'pools', ...PLAN_TEXT].includes(key)) plan[key] = value; }
      let targets = [...plan.targets];
      if (p.removeTargets !== undefined) {
        if (!Array.isArray(p.removeTargets)) fail();
        const gone = new Set(p.removeTargets); targets = targets.filter(t => !gone.has(t.heroId));
      }
      if (p.upsertTargets !== undefined) {
        if (!Array.isArray(p.upsertTargets)) fail();
        // In order, so the hero each one goes after is already in place. An edit that did not move
        // the hero keeps it where it is now; a move goes after the same hero, or failing that before
        // the same hero, as in the sender's plan.
        const index = heroId => heroId == null ? -1 : targets.findIndex(t => t.heroId === heroId);
        for (const row of p.upsertTargets) {
          if (!object(row) || !object(row.target)) fail();
          const at = index(row.target.heroId);
          if (!row.moved && at >= 0) { targets[at] = row.target; continue; }
          if (at >= 0) targets.splice(at, 1);
          const after = index(row.after), next = index(row.before);
          targets.splice(after >= 0 ? after + 1 : next >= 0 ? next : row.after == null ? 0 : targets.length, 0, row.target);
        }
      }
      plan.targets = targets;
      if (p.pools !== undefined) {
        if (!object(p.pools)) fail();
        const pools = { ...plan.pools };
        for (const [id, pool] of Object.entries(p.pools)) { if (pool === null) delete pools[id]; else pools[id] = pool; }
        plan.pools = pools;
      }
      state.plan = plan;
    }
  }
  return { name, state };
}
