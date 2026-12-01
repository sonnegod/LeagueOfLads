// Maximum bipartite matching: one option cannot cover two slots.
export function supportedAssignments(graph) {
  const matched = new Map();
  function visit(id, seen) {
    for (const option of graph[id] || []) {
      if (seen.has(option)) continue;
      seen.add(option);
      if (!matched.has(option) || visit(matched.get(option), seen)) { matched.set(option, id); return true; }
    }
    return false;
  }
  let count = 0;
  for (const id of Object.keys(graph)) if (visit(id, new Set())) count++;
  return count;
}
