function legacyFunctionId(fn) {
  return fn.id || `${fn.file}::${fn.className ? `${fn.className}.` : ''}${fn.name}`;
}
function normalizeLegacy(callTreeData) {
  const nodes = [];
  for (const feature of callTreeData?.features || []) {
    for (const classNode of feature.classes || []) {
      nodes.push({ ...classNode, id: legacyFunctionId(classNode), kind: 'class', label: classNode.name });
    }
    for (const fn of feature.functions || []) {
      nodes.push({
        ...fn,
        id: legacyFunctionId(fn),
        kind: fn.kind || (fn.className ? 'method' : 'function'),
        label: fn.className ? `${fn.className}.${fn.name}` : fn.name,
      });
    }
  }
  const byName = new Map();
  for (const node of nodes) {
    for (const name of [node.name, node.label]) byName.set(name, [...(byName.get(name) || []), node]);
  }
  const edges = [];
  const keys = new Set();
  for (const source of nodes) {
    for (const call of source.calls || []) {
      const choices = byName.get(call) || [];
      const target = choices.find((item) => item.file === source.file) || choices[0];
      if (!target || target.id === source.id) continue;
      const id = `calls:${source.id}→${target.id}`;
      if (!keys.has(id)) { keys.add(id); edges.push({ id, from: source.id, to: target.id, kind: 'calls' }); }
    }
  }
  return { nodes, edges };
}

function normalizedData(callTreeData) {
  if (!callTreeData?.symbols?.length) return normalizeLegacy(callTreeData);
  return {
    nodes: callTreeData.symbols.map((symbol) => ({
      ...symbol,
      label: symbol.className ? `${symbol.className}.${symbol.name}` : symbol.name,
    })),
    edges: (callTreeData.relations || []).map((relation) => ({ ...relation })),
  };
}

export function normalizeCallGraphData(callTreeData) {
  return normalizedData(callTreeData);
}

const PROJECT_CONTEXT_RELATIONS = new Set(['calls', 'constructs', 'extends']);

function scopeFromNormalized(normalized, { filePath, includeProjectContext = false } = {}) {
  if (!filePath) {
    return {
      ...normalized,
      localNodeCount: normalized.nodes.length,
      externalNodeCount: 0,
      externalIncomingCount: 0,
      externalOutgoingCount: 0,
      externalFileCount: 0,
      hasProjectContext: false,
    };
  }

  const localNodes = normalized.nodes.filter((node) => node.file === filePath);
  const localIds = new Set(localNodes.map((node) => node.id));
  const internalEdges = normalized.edges.filter((edge) => localIds.has(edge.from) && localIds.has(edge.to));
  const incomingBoundary = normalized.edges.filter((edge) => (
    PROJECT_CONTEXT_RELATIONS.has(edge.kind || 'calls')
    && !localIds.has(edge.from)
    && localIds.has(edge.to)
  ));
  const outgoingBoundary = normalized.edges.filter((edge) => (
    PROJECT_CONTEXT_RELATIONS.has(edge.kind || 'calls')
    && localIds.has(edge.from)
    && !localIds.has(edge.to)
  ));
  const boundaryEdges = [...incomingBoundary, ...outgoingBoundary];
  const boundaryNodeIds = new Set(boundaryEdges.flatMap((edge) => [edge.from, edge.to]));
  const externalBoundaryIds = new Set([...boundaryNodeIds].filter((id) => !localIds.has(id)));

  let nodes = localNodes;
  let edges = internalEdges;
  if (includeProjectContext && boundaryEdges.length) {
    const visibleIds = new Set([...localIds, ...externalBoundaryIds]);
    // When an external method is the caller, include its owner class as a small
    // amount of structural context. Do not expand unrelated external chains.
    const ownerEdges = normalized.edges.filter((edge) => (
      edge.kind === 'contains'
      && externalBoundaryIds.has(edge.to)
      && !localIds.has(edge.from)
    ));
    for (const edge of ownerEdges) visibleIds.add(edge.from);
    nodes = normalized.nodes.filter((node) => visibleIds.has(node.id));
    edges = [...internalEdges, ...boundaryEdges, ...ownerEdges].filter((edge, index, values) => (
      values.findIndex((candidate) => (
        (candidate.id && candidate.id === edge.id)
        || (!candidate.id && !edge.id && candidate.from === edge.from && candidate.to === edge.to && candidate.kind === edge.kind)
      )) === index
    ));
  }

  const externalNodes = normalized.nodes.filter((node) => externalBoundaryIds.has(node.id));
  return {
    nodes,
    edges,
    localNodeCount: localNodes.length,
    externalNodeCount: externalNodes.length,
    externalIncomingCount: new Set(incomingBoundary.map((edge) => edge.from)).size,
    externalOutgoingCount: new Set(outgoingBoundary.map((edge) => edge.to)).size,
    externalFileCount: new Set(externalNodes.map((node) => node.file)).size,
    hasProjectContext: boundaryEdges.length > 0,
  };
}

export function selectCallGraphScope(callTreeData, options = {}) {
  return scopeFromNormalized(normalizedData(callTreeData), options);
}

function selectVisible(nodes, edges, { filePath, query, focusId, maxNodes }) {
  let scoped = filePath ? nodes.filter((node) => node.file === filePath) : nodes;
  const scopedIds = new Set(scoped.map((node) => node.id));
  let scopedEdges = edges.filter((edge) => scopedIds.has(edge.from) && scopedIds.has(edge.to));
  const normalizedQuery = String(query || '').trim().toLocaleLowerCase();

  if (normalizedQuery) {
    const matched = new Set(scoped
      .filter((node) => `${node.label} ${node.file} ${node.kind}`.toLocaleLowerCase().includes(normalizedQuery))
      .map((node) => node.id));
    for (const edge of scopedEdges) {
      if (matched.has(edge.from) || matched.has(edge.to)) { matched.add(edge.from); matched.add(edge.to); }
    }
    scoped = scoped.filter((node) => matched.has(node.id));
  }

  if (focusId && scopedIds.has(focusId)) {
    const focused = new Set([focusId]);
    for (const edge of scopedEdges) {
      if (edge.from === focusId || edge.to === focusId) { focused.add(edge.from); focused.add(edge.to); }
    }
    if (normalizedQuery) scoped = scoped.filter((node) => focused.has(node.id));
  }

  const totalNodes = scoped.length;
  const limit = Number.isFinite(maxNodes) ? Math.max(1, maxNodes) : 180;
  if (scoped.length > limit) {
    const degree = Object.fromEntries(scoped.map((node) => [node.id, 0]));
    for (const edge of scopedEdges) {
      if (degree[edge.from] !== undefined) degree[edge.from] += edge.kind === 'contains' ? 1 : 3;
      if (degree[edge.to] !== undefined) degree[edge.to] += edge.kind === 'contains' ? 1 : 3;
    }
    const required = new Set([focusId].filter(Boolean));
    for (const node of scoped) {
      if (node.kind === 'class' && (node.members || []).some((id) => required.has(id))) required.add(node.id);
    }
    const ranked = [...scoped].sort((a, b) => {
      const requiredDiff = Number(required.has(b.id)) - Number(required.has(a.id));
      return requiredDiff || (degree[b.id] || 0) - (degree[a.id] || 0) || a.file.localeCompare(b.file) || a.label.localeCompare(b.label);
    });
    const visibleIds = new Set(ranked.slice(0, limit).map((node) => node.id));
    scoped = scoped.filter((node) => visibleIds.has(node.id));
  }

  const visibleIds = new Set(scoped.map((node) => node.id));
  scopedEdges = scopedEdges.filter((edge) => visibleIds.has(edge.from) && visibleIds.has(edge.to));
  return { nodes: scoped, edges: scopedEdges, totalNodes, truncated: totalNodes > scoped.length };
}

function layout(nodes, edges, containerWidth = 820) {
  const incoming = Object.fromEntries(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of edges) {
    incoming[edge.to] = (incoming[edge.to] || 0) + 1;
    outgoing.get(edge.from)?.push(edge.to);
  }

  const levels = new Map();
  const queue = nodes.filter((node) => incoming[node.id] === 0);
  for (const node of queue) levels.set(node.id, 0);
  let cursor = 0;
  while (cursor < queue.length) {
    const node = queue[cursor++];
    const level = levels.get(node.id) || 0;
    for (const targetId of outgoing.get(node.id) || []) {
      levels.set(targetId, Math.max(levels.get(targetId) || 0, level + 1));
      incoming[targetId] -= 1;
      if (incoming[targetId] === 0) {
        const target = nodes.find((item) => item.id === targetId);
        if (target) queue.push(target);
      }
    }
  }

  const unresolved = nodes.filter((node) => !levels.has(node.id));
  const fallbackLevel = levels.size ? Math.max(...levels.values()) + 1 : 0;
  // Cycles cannot be topologically ordered. Keep them together in one final,
  // naturally wide layer instead of inventing extra rows that look like flow.
  unresolved.forEach((node) => levels.set(node.id, fallbackLevel));

  const groups = new Map();
  for (const node of nodes) {
    const level = levels.get(node.id) || 0;
    groups.set(level, [...(groups.get(level) || []), node]);
  }

  // Keep the call graph on the same spatial system as the dependency graph.
  const NODE_W = 184;
  const NODE_H = 66;
  const COLUMN_GAP = 28;
  const ROW_GAP = 94;
  const TOP_PADDING = 50;
  const SIDE_PADDING = 50;
  const orderedGroups = [...groups.entries()].sort((a, b) => a[0] - b[0]);
  for (const [, group] of orderedGroups) {
    group.sort((a, b) => a.file.localeCompare(b.file) || a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label));
  }

  // A logical call level must remain a single visual row. Wrapping a level to
  // fit the viewport makes unrelated rows appear upstream/downstream of each
  // other. Let the canvas grow horizontally, as the dependency graph does.
  const widest = Math.max(1, ...orderedGroups.map(([, group]) => group.length));
  const canvasWidth = Math.max(containerWidth, widest * NODE_W + (widest - 1) * COLUMN_GAP + SIDE_PADDING * 2);
  const positioned = [];
  for (const [layerIndex, [level, group]] of orderedGroups.entries()) {
    const totalWidth = group.length * NODE_W + (group.length - 1) * COLUMN_GAP;
    const startX = (canvasWidth - totalWidth) / 2;
    group.forEach((node, index) => positioned.push({
      ...node,
      level,
      layerIndex,
      x: startX + index * (NODE_W + COLUMN_GAP),
      y: TOP_PADDING + layerIndex * (NODE_H + ROW_GAP),
      width: NODE_W,
      height: NODE_H,
      w: NODE_W,
      h: NODE_H,
      cx: startX + index * (NODE_W + COLUMN_GAP) + NODE_W / 2,
      cy: TOP_PADDING + layerIndex * (NODE_H + ROW_GAP) + NODE_H / 2,
    }));
  }
  return {
    nodes: positioned,
    width: canvasWidth,
    height: Math.max(450, TOP_PADDING + orderedGroups.length * (NODE_H + ROW_GAP) + 60),
    nodeWidth: NODE_W,
    nodeHeight: NODE_H,
    layerCount: orderedGroups.length,
  };
}

export function buildCallGraph(callTreeData, options = {}) {
  const normalized = normalizedData(callTreeData);
  const scoped = scopeFromNormalized(normalized, options);
  const visible = selectVisible(scoped.nodes, scoped.edges, { ...options, filePath: null });
  const positioned = layout(visible.nodes, visible.edges, options.containerWidth);
  return {
    ...positioned,
    edges: visible.edges,
    totalNodes: visible.totalNodes,
    totalAvailableNodes: scoped.nodes.length,
    truncated: visible.truncated,
    scope: {
      localNodeCount: scoped.localNodeCount,
      externalNodeCount: scoped.externalNodeCount,
      externalIncomingCount: scoped.externalIncomingCount,
      externalOutgoingCount: scoped.externalOutgoingCount,
      externalFileCount: scoped.externalFileCount,
      hasProjectContext: scoped.hasProjectContext,
    },
  };
}
