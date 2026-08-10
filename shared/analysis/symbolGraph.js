import { analyzeSymbolDataFlow } from './dataFlow.js';

const SOURCE_EXTENSIONS = new Set([
  'py', 'pyi', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts',
  'java', 'kt', 'kts', 'go', 'rs', 'c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp',
  'lua',
]);

const CALL_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'throw', 'raise',
  'typeof', 'sizeof', 'await', 'yield', 'assert', 'lambda', 'match', 'case',
  'print', 'len', 'range', 'int', 'float', 'str', 'list', 'dict', 'tuple', 'set',
  'super', 'isinstance', 'enumerate', 'zip', 'map', 'filter', 'sorted', 'reversed',
  'min', 'max', 'sum', 'abs', 'round', 'type', 'getattr', 'setattr', 'hasattr',
  'open', 'format', 'iter', 'next', 'any', 'all', 'require', 'import',
]);

const METHOD_PREFIXES = new Set([
  'public', 'private', 'protected', 'static', 'async', 'abstract', 'final', 'override',
  'virtual', 'inline', 'constexpr', 'synchronized', 'native', 'open', 'internal',
]);

function extension(filePath = '') {
  return filePath.split('.').pop()?.toLowerCase() || '';
}
export function isSymbolSource(filePath = '') {
  return SOURCE_EXTENSIONS.has(extension(filePath));
}

function leadingIndent(line = '') {
  return line.length - line.trimStart().length;
}

function qualifiedName(symbol) {
  return symbol.className ? `${symbol.className}.${symbol.name}` : symbol.name;
}

function makeSymbolId(symbol) {
  return `${symbol.file}::${symbol.kind}:${qualifiedName(symbol)}@${symbol.line}`;
}

function splitParams(raw = '') {
  return raw.split(',')
    .map((value) => value.trim())
    .filter((value) => value && !/^(?:self|cls|this)$/.test(value))
    .slice(0, 24);
}

function findIndentedEnd(lines, start, indent) {
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (leadingIndent(lines[index]) <= indent) { end = index; break; }
  }
  return end;
}

function braceDelta(line = '') {
  const withoutLineComment = line.replace(/\/\/.*$/, '').replace(/#.*$/, '');
  const withoutStrings = withoutLineComment.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '');
  return (withoutStrings.match(/\{/g) || []).length - (withoutStrings.match(/\}/g) || []).length;
}

function findBraceStart(lines, start, lookahead = 8) {
  for (let index = start; index < Math.min(lines.length, start + lookahead); index += 1) {
    if (lines[index].includes('{')) return index;
    if (index > start && /[;=]\s*$/.test(lines[index])) break;
  }
  return -1;
}

function findBraceEnd(lines, start) {
  const braceStart = findBraceStart(lines, start);
  if (braceStart < 0) return Math.min(lines.length, start + 1);
  let depth = 0;
  for (let index = braceStart; index < lines.length; index += 1) {
    depth += braceDelta(lines[index]);
    if (depth <= 0 && index > braceStart) return index + 1;
  }
  return lines.length;
}

function extractCalls(source, className) {
  const calls = new Set();
  const normalized = String(source)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/--.*$/gm, ' ')
    .replace(/#.*$/gm, ' ')
    .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, ' ');
  const matcher = /\b(?:new\s+)?([A-Za-z_$][\w$]*(?:\s*[.:]\s*[A-Za-z_$][\w$]*)*)\s*\(/g;
  for (const match of normalized.matchAll(matcher)) {
    let name = match[1].replace(/\s+/g, '').replaceAll(':', '.');
    if (name.startsWith('self.') || name.startsWith('this.') || name.startsWith('cls.')) {
      name = className ? `${className}.${name.split('.')[1]}` : name.split('.')[1];
    }
    const leaf = name.split('.').at(-1);
    if (!leaf || CALL_KEYWORDS.has(leaf) || CALL_KEYWORDS.has(name)) continue;
    calls.add(name);
  }
  return [...calls];
}

function luaBlockDelta(line = '') {
  const source = line
    .replace(/--.*$/, '')
    .replace(/(['"])(?:\\.|(?!\1).)*\1/g, ' ');
  const functions = (source.match(/\bfunction\b/g) || []).length;
  const conditions = (source.match(/\bif\b[^\n]*?\bthen\b/g) || []).length;
  const loops = (source.match(/\b(?:for|while)\b[^\n]*?\bdo\b/g) || []).length;
  const standaloneDo = /^\s*do\b/.test(source) ? 1 : 0;
  const repeats = (source.match(/\brepeat\b/g) || []).length;
  const ends = (source.match(/\bend\b/g) || []).length;
  const untils = (source.match(/\buntil\b/g) || []).length;
  return functions + conditions + loops + standaloneDo + repeats - ends - untils;
}

function findLuaEnd(lines, start) {
  let depth = 0;
  for (let index = start; index < lines.length; index += 1) {
    depth += luaBlockDelta(lines[index]);
    if (index > start && depth <= 0) return index + 1;
  }
  return lines.length;
}

function parseLua(file, symbols) {
  const lines = file.content.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const declaration = line.match(/^\s*(?:local\s+)?function\s+([A-Za-z_]\w*(?:(?:[.:])[A-Za-z_]\w*)*)\s*\(([^)]*)\)/);
    const assignment = line.match(/^\s*(?:local\s+)?([A-Za-z_]\w*(?:(?:[.:])[A-Za-z_]\w*)*)\s*=\s*function\s*\(([^)]*)\)/);
    const match = declaration || assignment;
    if (!match) continue;
    const name = match[1].replaceAll(':', '.');
    const end = findLuaEnd(lines, index);
    const body = lines.slice(index + 1, Math.max(index + 1, end - 1)).join('\n');
    addSymbol(symbols, {
      kind: 'function',
      name,
      className: null,
      file: file.path,
      line: index + 1,
      endLine: end,
      params: splitParams(match[2] || ''),
      calls: extractCalls(body),
      dataFlowSource: body,
      dataFlowStartLine: index + 2,
    });
  }
}

function addSymbol(symbols, value) {
  const { dataFlowSource, dataFlowStartLine, ...symbolValue } = value;
  const symbol = { ...symbolValue };
  symbol.id = makeSymbolId(symbol);
  if (typeof dataFlowSource === 'string') {
    symbol.dataFlow = analyzeSymbolDataFlow({
      symbolId: symbol.id,
      params: symbol.params || [],
      source: dataFlowSource,
      startLine: dataFlowStartLine || symbol.line,
      declarationLine: symbol.line,
    });
  }
  symbols.push(symbol);
  return symbol;
}

function parsePython(file, symbols) {
  const lines = file.content.split('\n');
  const classes = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trimStart();
    const match = trimmed.match(/^class\s+([A-Za-z_]\w*)\s*(?:\(([^)]*)\))?\s*:/);
    if (!match) continue;
    const indent = leadingIndent(line);
    const end = findIndentedEnd(lines, index, indent);
    const symbol = addSymbol(symbols, {
      kind: 'class', name: match[1], file: file.path, line: index + 1, endLine: end,
      bases: splitParams(match[2] || ''), params: [], calls: [], members: [],
    });
    classes.push({ symbol, indent, start: index, end });
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trimStart();
    const match = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
    if (!match) continue;
    const indent = leadingIndent(line);
    const owner = classes
      .filter((entry) => entry.start < index && index < entry.end && indent > entry.indent)
      .sort((a, b) => b.indent - a.indent)[0];
    let signature = line.slice(line.indexOf('(') + 1);
    let signatureEnd = index;
    while (!signature.includes(')') && signatureEnd < lines.length - 1) {
      signatureEnd += 1;
      signature += ` ${lines[signatureEnd].trim()}`;
    }
    const close = signature.lastIndexOf(')');
    const params = splitParams(close >= 0 ? signature.slice(0, close) : signature);
    const end = findIndentedEnd(lines, index, indent);
    const body = lines.slice(signatureEnd + 1, end).join('\n');
    const symbol = addSymbol(symbols, {
      kind: owner ? 'method' : 'function', name: match[1], className: owner?.symbol.name || null,
      file: file.path, line: index + 1, endLine: end, params,
      calls: extractCalls(body, owner?.symbol.name),
      dataFlowSource: body,
      dataFlowStartLine: signatureEnd + 2,
    });
    if (owner) owner.symbol.members.push(symbol.id);
  }
}

function classRangesForBraces(file, lines, symbols) {
  const ranges = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/\bclass\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+([A-Za-z_$][\w$]*))?/);
    if (!match) continue;
    const end = findBraceEnd(lines, index);
    const symbol = addSymbol(symbols, {
      kind: 'class', name: match[1], file: file.path, line: index + 1, endLine: end,
      bases: match[2] ? [match[2]] : [], params: [], calls: [], members: [],
    });
    ranges.push({ symbol, start: index, end });
  }
  return ranges;
}

function parseBraceLanguage(file, symbols) {
  const lines = file.content.split('\n');
  const classRanges = classRangesForBraces(file, lines, symbols);
  const seenLines = new Set();

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (!trimmed || /^(?:\/\/|\*|#)/.test(trimmed)) continue;
    const owner = classRanges
      .filter((entry) => entry.start < index && index < entry.end)
      .sort((a, b) => b.start - a.start)[0];
    let name = '';
    let rawParams = '';

    const functionMatch = trimmed.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)/);
    const arrowMatch = trimmed.match(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>/);
    const goRustMatch = trimmed.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:func\s+(?:\([^)]*\)\s*)?|fn\s+)([A-Za-z_$][\w$]*)\s*\(([^)]*)/);
    if (functionMatch) { [, name, rawParams = ''] = functionMatch; }
    else if (arrowMatch) { name = arrowMatch[1]; rawParams = arrowMatch[2] || arrowMatch[3] || ''; }
    else if (goRustMatch) { [, name, rawParams = ''] = goRustMatch; }
    else if (owner && trimmed.includes('(') && !/^(?:if|for|while|switch|catch|return|throw|new)\b/.test(trimmed)) {
      const beforeParen = trimmed.slice(0, trimmed.indexOf('(')).trim();
      const tokens = beforeParen.split(/\s+/).filter((token) => !METHOD_PREFIXES.has(token));
      const candidate = tokens.at(-1)?.replace(/^(?:get|set)\s+/, '') || '';
      if (/^[A-Za-z_$][\w$]*$/.test(candidate)) {
        name = candidate;
        rawParams = trimmed.slice(trimmed.indexOf('(') + 1).split(')')[0];
      }
    }
    if (!name || seenLines.has(index)) continue;
    seenLines.add(index);
    const end = findBraceEnd(lines, index);
    const body = lines.slice(index + 1, Math.max(index + 1, end - 1)).join('\n');
    const symbol = addSymbol(symbols, {
      kind: owner ? 'method' : 'function', name, className: owner?.symbol.name || null,
      file: file.path, line: index + 1, endLine: end, params: splitParams(rawParams),
      calls: extractCalls(body, owner?.symbol.name),
      dataFlowSource: body,
      dataFlowStartLine: index + 2,
    });
    if (owner) owner.symbol.members.push(symbol.id);
  }
}

function resolveRelations(symbols) {
  const relations = [];
  const relationKeys = new Set();
  const byName = new Map();
  const byQualified = new Map();
  const classesByName = new Map();
  const byId = new Map(symbols.map((symbol) => [symbol.id, symbol]));

  for (const symbol of symbols) {
    byName.set(symbol.name, [...(byName.get(symbol.name) || []), symbol]);
    byQualified.set(qualifiedName(symbol), [...(byQualified.get(qualifiedName(symbol)) || []), symbol]);
    if (symbol.kind === 'class') classesByName.set(symbol.name, [...(classesByName.get(symbol.name) || []), symbol]);
    symbol.callTargets = [];
    symbol.calledBy = [];
  }

  const addRelation = (from, to, kind, raw = '') => {
    if (!from || !to || from.id === to.id) return;
    const key = `${kind}:${from.id}→${to.id}`;
    if (relationKeys.has(key)) return;
    relationKeys.add(key);
    relations.push({ id: key, from: from.id, to: to.id, kind, raw });
  };

  for (const owner of symbols.filter((symbol) => symbol.kind === 'class')) {
    for (const memberId of owner.members || []) addRelation(owner, byId.get(memberId), 'contains');
    for (const base of owner.bases || []) {
      const choices = classesByName.get(base.split('.').at(-1)) || [];
      addRelation(owner, choices.find((entry) => entry.file === owner.file) || choices[0], 'extends', base);
    }
  }

  for (const source of symbols.filter((symbol) => symbol.kind !== 'class')) {
    for (const raw of source.calls || []) {
      const leaf = raw.split('.').at(-1);
      const choices = raw.includes('.') ? (byQualified.get(raw) || []) : (byName.get(raw) || []);
      const sameClass = source.className ? choices.find((item) => item.className === source.className) : null;
      const sameFile = choices.find((item) => item.file === source.file);
      const classChoice = (classesByName.get(raw) || classesByName.get(leaf) || [])[0];
      const target = sameClass || sameFile || (choices.length === 1 ? choices[0] : choices[0]) || classChoice;
      if (target) addRelation(source, target, target.kind === 'class' ? 'constructs' : 'calls', raw);
    }
  }

  for (const relation of relations) {
    if (!['calls', 'constructs'].includes(relation.kind)) continue;
    const source = byId.get(relation.from);
    const target = byId.get(relation.to);
    if (source && !source.callTargets.includes(target.id)) source.callTargets.push(target.id);
    if (target && !target.calledBy.includes(source.id)) target.calledBy.push(source.id);
  }
  return relations;
}

function legacyFeatures(symbols) {
  const grouped = new Map();
  for (const symbol of symbols) {
    grouped.set(symbol.file, [...(grouped.get(symbol.file) || []), symbol]);
  }
  return [...grouped.entries()].map(([filePath, entries]) => {
    const functions = entries.filter((entry) => entry.kind !== 'class');
    return {
      name: filePath.split('/').pop()?.replace(/\.[^.]+$/, '') || filePath,
      description: filePath,
      entryPoint: functions[0]?.name,
      entryFile: filePath,
      classes: entries.filter((entry) => entry.kind === 'class'),
      functions: functions.map((entry) => ({
        ...entry,
        description: '',
        isClass: entry.kind === 'method',
        calledBy: entry.calledBy.map((id) => {
          const caller = symbols.find((symbol) => symbol.id === id);
          return caller ? qualifiedName(caller) : id;
        }),
      })),
    };
  });
}

export function generateCallTree(codeFiles = []) {
  const uniqueFiles = new Map();
  for (const file of codeFiles) {
    if (!file?.path || typeof file.content !== 'string' || !isSymbolSource(file.path)) continue;
    if (/^(?:\/\/|#)\s*(?:加载中|加载失败)/.test(file.content.trim())) continue;
    uniqueFiles.set(file.path, file);
  }

  const symbols = [];
  for (const file of uniqueFiles.values()) {
    if (/^pyi?$/.test(extension(file.path))) parsePython(file, symbols);
    else if (extension(file.path) === 'lua') parseLua(file, symbols);
    else parseBraceLanguage(file, symbols);
  }
  const relations = resolveRelations(symbols);
  return {
    version: 3,
    generatedAt: new Date().toISOString(),
    filesAnalyzed: [...uniqueFiles.keys()],
    symbols,
    relations,
    features: legacyFeatures(symbols),
    stats: {
      files: uniqueFiles.size,
      classes: symbols.filter((symbol) => symbol.kind === 'class').length,
      functions: symbols.filter((symbol) => symbol.kind === 'function').length,
      methods: symbols.filter((symbol) => symbol.kind === 'method').length,
      calls: relations.filter((relation) => ['calls', 'constructs'].includes(relation.kind)).length,
      dataNodes: symbols.reduce((sum, symbol) => sum + (symbol.dataFlow?.nodes?.length || 0), 0),
      dataEdges: symbols.reduce((sum, symbol) => sum + (symbol.dataFlow?.edges?.length || 0), 0),
    },
  };
}
