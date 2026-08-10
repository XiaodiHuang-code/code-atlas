const NODE_WIDTH = 176;
const NODE_HEIGHT = 72;
const COLUMN_GAP = 34;
const ROW_GAP = 92;
const SIDE_PADDING = 54;
const TOP_PADDING = 54;

export function buildDataFlowGraph(dataFlow, { containerWidth = 820 } = {}) {
  const sourceNodes = Array.isArray(dataFlow?.nodes) ? dataFlow.nodes : [];
  const sourceEdges = Array.isArray(dataFlow?.edges) ? dataFlow.edges : [];
  const ids = new Set(sourceNodes.map((node) => node.id));
  const edges = sourceEdges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  const incoming = new Map(sourceNodes.map((node) => [node.id, 0]));
  const outgoing = new Map(sourceNodes.map((node) => [node.id, []]));
  for (const edge of edges) {
    incoming.set(edge.to, (incoming.get(edge.to) || 0) + 1);
    outgoing.get(edge.from)?.push(edge.to);
  }

  const levels = new Map();
  const queue = sourceNodes.filter((node) => (incoming.get(node.id) || 0) === 0);
  queue.forEach((node) => levels.set(node.id, node.kind === 'input' ? 0 : 1));
  let cursor = 0;
  while (cursor < queue.length) {
    const current = queue[cursor++];
    const level = levels.get(current.id) || 0;
    for (const targetId of outgoing.get(current.id) || []) {
      levels.set(targetId, Math.max(levels.get(targetId) || 0, level + 1));
      incoming.set(targetId, (incoming.get(targetId) || 0) - 1);
      if (incoming.get(targetId) === 0) {
        const target = sourceNodes.find((node) => node.id === targetId);
        if (target) queue.push(target);
      }
    }
  }

  let fallback = levels.size ? Math.max(...levels.values()) + 1 : 0;
  for (const node of sourceNodes) {
    if (levels.has(node.id)) continue;
    levels.set(node.id, node.kind === 'input' ? 0 : fallback++);
  }
  const groups = new Map();
  for (const node of sourceNodes) {
    const level = levels.get(node.id) || 0;
    groups.set(level, [...(groups.get(level) || []), node]);
  }
  const ordered = [...groups.entries()].sort((left, right) => left[0] - right[0]);
  ordered.forEach(([, nodes]) => nodes.sort((left, right) => (left.line || 0) - (right.line || 0) || left.label.localeCompare(right.label)));
  const widest = Math.max(1, ...ordered.map(([, nodes]) => nodes.length));
  const width = Math.max(containerWidth, widest * NODE_WIDTH + (widest - 1) * COLUMN_GAP + SIDE_PADDING * 2);
  const nodes = [];
  ordered.forEach(([level, group], layerIndex) => {
    const rowWidth = group.length * NODE_WIDTH + Math.max(0, group.length - 1) * COLUMN_GAP;
    const startX = (width - rowWidth) / 2;
    group.forEach((node, index) => nodes.push({
      ...node,
      level,
      layerIndex,
      x: startX + index * (NODE_WIDTH + COLUMN_GAP),
      y: TOP_PADDING + layerIndex * (NODE_HEIGHT + ROW_GAP),
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      cx: startX + index * (NODE_WIDTH + COLUMN_GAP) + NODE_WIDTH / 2,
      cy: TOP_PADDING + layerIndex * (NODE_HEIGHT + ROW_GAP) + NODE_HEIGHT / 2,
    }));
  });
  return {
    nodes,
    edges,
    width,
    height: Math.max(450, TOP_PADDING + ordered.length * (NODE_HEIGHT + ROW_GAP) + 60),
    layerCount: ordered.length,
  };
}

