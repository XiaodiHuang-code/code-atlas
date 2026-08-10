const MAX_DATA_NODES = 96;
const MAX_DATA_EDGES = 192;

const IGNORED_IDENTIFIERS = new Set([
  'true', 'false', 'null', 'undefined', 'none', 'nil', 'return', 'await', 'yield',
  'new', 'this', 'self', 'cls', 'const', 'let', 'var', 'local', 'if', 'else',
  'for', 'while', 'switch', 'case', 'try', 'catch', 'finally', 'throw', 'raise',
  'async', 'function', 'def', 'fn', 'func', 'pub', 'static', 'public', 'private',
  'protected', 'string', 'number', 'boolean', 'int', 'float', 'double', 'bool',
]);

const SIDE_EFFECT_NAMES = /(?:^|\.)(?:save|write|insert|update|delete|remove|send|publish|emit|dispatch|commit|flush|execute|request|fetch|post|put|patch|log|print|push|append|set|add)$/i;

function cleanLine(line = '') {
  return String(line)
    .replace(/\/\/.*$/, '')
    .replace(/--.*$/, '')
    .replace(/#.*$/, '')
    .trim();
}

function parameterName(raw = '') {
  let value = String(raw).trim().replace(/^\.\.\./, '');
  if (!value || /^(?:self|cls|this)$/.test(value)) return '';
  value = value.split('=')[0].trim();
  if (value.includes(':')) value = value.split(':')[0].trim();
  value = value.replace(/^(?:const|mut|ref|inout|final)\s+/, '');
  const identifiers = value.match(/[A-Za-z_$][\w$]*/g) || [];
  if (!identifiers.length) return '';
  if (identifiers.length === 1) return identifiers[0];
  // Java/Kotlin/C-family declarations put the variable name last. Go and Rust
  // parameters are normally normalized through the colon branch above.
  return identifiers.at(-1);
}

function identifiers(expression = '') {
  const withoutStrings = String(expression).replace(/(['"`])(?:\\.|(?!\1).)*\1/g, ' ');
  const found = withoutStrings.match(/[A-Za-z_$][\w$]*/g) || [];
  return [...new Set(found.filter((name) => !IGNORED_IDENTIFIERS.has(name.toLowerCase())))];
}

function callIn(expression = '') {
  const match = String(expression).match(/\b(?:await\s+|new\s+)?([A-Za-z_$][\w$]*(?:[.:][A-Za-z_$][\w$]*)*)\s*\((.*)\)/);
  if (!match) return null;
  return { callee: match[1].replaceAll(':', '.'), args: match[2] || '' };
}

function assignmentIn(line = '') {
  const match = String(line).match(/^(?:(?:export\s+)?(?:const|let|var|local|final)\s+)?((?:this|self|cls)\.[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*)(?:\s*:[^=]+)?\s*(?::=|=(?!=))\s*(.+?);?$/);
  return match ? { target: match[1], expression: match[2].trim() } : null;
}

function returnIn(line = '') {
  const match = String(line).match(/^(?:return|yield)\b\s*(.*?);?$/);
  return match ? match[1].trim() : null;
}

function nodeId(symbolId, kind, line, suffix) {
  return `${symbolId}::data:${kind}:${line}:${suffix}`;
}

export function analyzeSymbolDataFlow({ symbolId, params = [], source = '', startLine = 1, declarationLine = startLine } = {}) {
  const nodes = [];
  const edges = [];
  const edgeKeys = new Set();
  const latestValue = new Map();
  let truncated = false;

  const addNode = (node) => {
    if (nodes.length >= MAX_DATA_NODES) { truncated = true; return null; }
    nodes.push(node);
    return node;
  };
  const addEdge = (from, to, kind, label = '') => {
    if (!from || !to || from === to) return;
    const key = `${kind}:${from}->${to}`;
    if (edgeKeys.has(key)) return;
    if (edges.length >= MAX_DATA_EDGES) { truncated = true; return; }
    edgeKeys.add(key);
    edges.push({ id: `${symbolId}::${key}`, from, to, kind, label });
  };
  const connectKnownValues = (expression, target, kind = 'derives') => {
    for (const name of identifiers(expression)) {
      const sourceId = latestValue.get(name);
      if (sourceId) addEdge(sourceId, target, kind, name);
    }
  };

  for (const rawParam of params) {
    const name = parameterName(rawParam);
    if (!name || latestValue.has(name)) continue;
    const node = addNode({
      id: nodeId(symbolId, 'input', declarationLine, name),
      kind: 'input',
      name,
      label: name,
      expression: rawParam,
      line: declarationLine,
      evidence: 'parameter',
    });
    if (node) latestValue.set(name, node.id);
  }

  const lines = String(source).split('\n');
  lines.forEach((rawLine, index) => {
    if (truncated) return;
    const line = cleanLine(rawLine);
    if (!line || /^(?:[{}]|else\b|elif\b|catch\b|finally\b)/.test(line)) return;
    const lineNumber = startLine + index;
    const assignment = assignmentIn(line);
    if (assignment) {
      const call = callIn(assignment.expression);
      const stateWrite = /^(?:this|self|cls)\./.test(assignment.target);
      const node = addNode({
        id: nodeId(symbolId, stateWrite ? 'state' : 'transform', lineNumber, nodes.length),
        kind: stateWrite ? 'state' : 'transform',
        name: assignment.target,
        label: assignment.target,
        operation: call ? call.callee : assignment.expression.slice(0, 120),
        expression: assignment.expression.slice(0, 240),
        line: lineNumber,
        evidence: 'assignment',
      });
      if (!node) return;
      connectKnownValues(assignment.expression, node.id, call ? 'argument' : 'derives');
      latestValue.set(assignment.target.split('.').at(-1), node.id);
      latestValue.set(assignment.target, node.id);
      return;
    }

    const returned = returnIn(line);
    if (returned !== null) {
      const call = callIn(returned);
      const node = addNode({
        id: nodeId(symbolId, 'output', lineNumber, nodes.length),
        kind: 'output',
        name: 'return',
        label: 'return',
        operation: call ? call.callee : returned.slice(0, 120),
        expression: returned.slice(0, 240),
        line: lineNumber,
        evidence: 'return',
      });
      if (node) connectKnownValues(returned, node.id, 'returns');
      return;
    }

    const call = callIn(line.replace(/^(?:await\s+)?/, ''));
    if (call && SIDE_EFFECT_NAMES.test(call.callee)) {
      const node = addNode({
        id: nodeId(symbolId, 'effect', lineNumber, nodes.length),
        kind: 'effect',
        name: call.callee,
        label: call.callee,
        operation: call.callee,
        expression: line.slice(0, 240),
        line: lineNumber,
        evidence: 'side-effect-call',
      });
      if (node) connectKnownValues(call.args, node.id, 'argument');
    }
  });

  return {
    version: 1,
    nodes,
    edges,
    truncated,
    stats: {
      inputs: nodes.filter((node) => node.kind === 'input').length,
      transforms: nodes.filter((node) => node.kind === 'transform').length,
      stateWrites: nodes.filter((node) => node.kind === 'state').length,
      effects: nodes.filter((node) => node.kind === 'effect').length,
      outputs: nodes.filter((node) => node.kind === 'output').length,
    },
  };
}
