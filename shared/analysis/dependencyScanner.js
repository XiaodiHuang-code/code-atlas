const LANGUAGE_BY_EXT = new Map([
  ['.py', 'Python'], ['.pyi', 'Python'],
  ['.js', 'JavaScript'], ['.jsx', 'JavaScript'], ['.mjs', 'JavaScript'], ['.cjs', 'JavaScript'],
  ['.ts', 'TypeScript'], ['.tsx', 'TypeScript'], ['.mts', 'TypeScript'], ['.cts', 'TypeScript'],
  ['.vue', 'Vue'], ['.svelte', 'Svelte'],
  ['.go', 'Go'], ['.rs', 'Rust'],
  ['.java', 'Java'], ['.kt', 'Kotlin'], ['.kts', 'Kotlin'],
  ['.c', 'C/C++'], ['.cc', 'C/C++'], ['.cpp', 'C/C++'], ['.cxx', 'C/C++'],
  ['.h', 'C/C++'], ['.hh', 'C/C++'], ['.hpp', 'C/C++'],
  ['.css', 'Styles'], ['.scss', 'Styles'], ['.sass', 'Styles'], ['.less', 'Styles'],
  ['.yaml', 'YAML'], ['.yml', 'YAML'],
  ['.sh', 'Shell'], ['.bash', 'Shell'], ['.zsh', 'Shell'], ['.fish', 'Shell'],
  ['.lua', 'Lua'], ['.rb', 'Ruby'], ['.php', 'PHP'], ['.swift', 'Swift'],
  ['.cs', 'C#'], ['.fs', 'F#'], ['.fsx', 'F#'], ['.dart', 'Dart'],
  ['.scala', 'Scala'], ['.ex', 'Elixir'], ['.exs', 'Elixir'], ['.hs', 'Haskell'],
  ['.clj', 'Clojure'], ['.cljs', 'ClojureScript'], ['.r', 'R'], ['.sql', 'SQL'],
  ['.proto', 'Protocol Buffers'], ['.sol', 'Solidity'], ['.ipynb', 'Notebook'],
]);

export const DEPENDENCY_SCANNER_VERSION = 'static-imports-v3';

// These languages have both an extractor and a matching internal-path resolver.
// Other recognized source files may still yield explicit file references, but
// must not be counted as completely relationship-scanned.
const COMPLETE_RELATION_LANGUAGES = new Set([
  'Python', 'JavaScript', 'TypeScript', 'Vue', 'Svelte', 'Go', 'Rust',
  'Java', 'Kotlin', 'C/C++', 'Styles', 'YAML', 'Shell', 'Lua', 'Ruby',
  'Notebook',
]);

const IGNORED_SEGMENTS = new Set([
  'node_modules', 'vendor', 'vendors', 'dist', 'build', 'coverage', '.next', '.nuxt',
  '.git', '.venv', 'venv', '__pycache__', 'target', 'out', 'generated',
]);

function extension(filePath) {
  const name = String(filePath || '').replaceAll('\\', '/').split('/').at(-1) || '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

export function dependencyLanguage(filePath) {
  return LANGUAGE_BY_EXT.get(extension(filePath)) || null;
}

export function hasCompleteDependencyRelationSupport(filePath) {
  return COMPLETE_RELATION_LANGUAGES.has(dependencyLanguage(filePath));
}

export function isDependencySourcePath(filePath) {
  const normalized = String(filePath || '').replaceAll('\\', '/').replace(/^\.\//, '');
  if (!dependencyLanguage(normalized)) return false;
  if (normalized.split('/').some((part) => IGNORED_SEGMENTS.has(part.toLowerCase()))) return false;
  if (/\.(?:min|bundle|generated)\.(?:js|css)$/i.test(normalized)) return false;
  if (/\.(?:lock|map)$/i.test(normalized)) return false;
  return true;
}

function addMatches(result, content, regex, kind) {
  for (const match of content.matchAll(regex)) {
    const specifier = match[1] || match[2];
    if (specifier) result.push({ kind, specifier: specifier.trim() });
  }
}

function extractPython(content) {
  const result = [];
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    let match = line.match(/^from\s+([.]*)([\w.]*)\s+import\s+(.+?)(?:\s+#.*)?$/);
    if (match) {
      result.push({
        kind: match[1] ? 'python-relative' : 'python-absolute',
        level: match[1].length,
        specifier: match[2],
        names: match[3].replace(/[()]/g, '').split(',').map((name) => name.trim().split(/\s+as\s+/)[0]).filter(Boolean),
      });
      continue;
    }
    match = line.match(/^import\s+(.+?)(?:\s+#.*)?$/);
    if (match) {
      for (const name of match[1].split(',')) {
        const specifier = name.trim().split(/\s+as\s+/)[0];
        if (specifier) result.push({ kind: 'python-absolute', level: 0, specifier, names: [] });
      }
    }
  }
  return result;
}

function extractJavaScript(content) {
  const result = [];
  addMatches(result, content, /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g, 'module');
  addMatches(result, content, /(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g, 'module');
  for (const match of content.matchAll(/(?:require|import)\s*\(\s*`([^`]*)`\s*\)/g)) {
    if (!match[1].includes('${')) result.push({ kind: 'module', specifier: match[1] });
  }
  return result;
}

function extractGo(content) {
  const result = [];
  const block = content.match(/import\s*\(([\s\S]*?)\)/m)?.[1] || '';
  addMatches(result, block, /(?:[\w.]+\s+)?["']([^"']+)["']/g, 'go');
  addMatches(result, content, /^import\s+(?:[\w.]+\s+)?["']([^"']+)["']/gm, 'go');
  return result;
}

function extractRust(content) {
  const result = [];
  addMatches(result, content, /^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/gm, 'rust-use');
  addMatches(result, content, /^\s*(?:pub\s+)?mod\s+([A-Za-z_]\w*)\s*;/gm, 'rust-mod');
  return result;
}

function extractLua(content) {
  const result = [];
  addMatches(result, content, /\brequire\s*(?:\(\s*)?["']([^"']+)["']\s*\)?/g, 'lua-require');
  addMatches(result, content, /\bdofile\s*\(\s*["']([^"']+)["']\s*\)/g, 'local-file');
  return result;
}

function extractRuby(content) {
  const result = [];
  addMatches(result, content, /^\s*require_relative\s*["']([^"']+)["']/gm, 'ruby-relative');
  addMatches(result, content, /^\s*require\s*["']([^"']+)["']/gm, 'ruby-require');
  addMatches(result, content, /^\s*load\s*["']([^"']+)["']/gm, 'ruby-relative');
  return result;
}

const LOCAL_FILE_EXTENSION = /\.(?:pyi?|[cm]?[jt]sx?|mts|cts|vue|svelte|go|rs|java|kts?|c|cc|cpp|cxx|h|hh|hpp|css|scss|sass|less|ya?ml|json|sh|bash|zsh|fish|lua|rb|php|swift|cs|fsx?|dart|scala|exs?|hs|clj|cljs|r|sql|proto|sol|ipynb)$/i;

function extractLocalFileReferences(content) {
  const result = [];
  const seen = new Set();
  const tokenPattern = /(?:^|[\s'"`:=,(\[])(\.?\.?\/?[A-Za-z0-9_@~.-]+(?:\/[A-Za-z0-9_@~.-]+)*\.(?:pyi?|[cm]?[jt]sx?|mts|cts|vue|svelte|go|rs|java|kts?|c|cc|cpp|cxx|h|hh|hpp|css|scss|sass|less|ya?ml|json|sh|bash|zsh|fish|lua|rb|php|swift|cs|fsx?|dart|scala|exs?|hs|clj|cljs|r|sql|proto|sol|ipynb))(?=$|[\s'"`,)\]}])/gim;
  for (const match of content.matchAll(tokenPattern)) {
    const specifier = match[1]?.trim();
    if (!specifier || !LOCAL_FILE_EXTENSION.test(specifier) || seen.has(specifier)) continue;
    seen.add(specifier);
    result.push({ kind: 'local-file', specifier });
  }
  return result;
}

function extractNotebook(content) {
  try {
    const notebook = JSON.parse(content);
    const source = (notebook.cells || [])
      .filter((cell) => cell?.cell_type === 'code')
      .flatMap((cell) => Array.isArray(cell.source) ? cell.source : [cell.source || ''])
      .join('\n');
    return [...extractPython(source), ...extractLocalFileReferences(source)];
  } catch {
    return extractLocalFileReferences(content);
  }
}

function extractJava(content) {
  const result = [];
  const importPattern = /^\s*import\s+(static\s+)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(\.\*)?\s*(?:\s+as\s+[A-Za-z_$][\w$]*)?\s*;?/gm;
  for (const match of content.matchAll(importPattern)) {
    const isStatic = Boolean(match[1]);
    const wildcard = Boolean(match[3]);
    let specifier = match[2];
    if (isStatic && !wildcard) {
      const segments = specifier.split('.');
      if (segments.length < 2) continue;
      segments.pop();
      specifier = segments.join('.');
    }
    result.push({
      kind: isStatic ? 'java-static' : (wildcard ? 'java-package-wildcard' : 'java'),
      specifier,
    });
  }
  return result;
}

function extractCpp(content) {
  const result = [];
  for (const rawLine of content.split('\n')) {
    const line = rawLine.match(/^\s*#\s*include\s*(?:"([^"\r\n]+)"|<([^>\r\n]+)>)/);
    if (line?.[1]) result.push({ kind: 'include-local', specifier: line[1] });
    else if (line?.[2]) result.push({ kind: 'include-system', specifier: line[2] });
  }
  return result;
}

function styleReferenceKind(specifier) {
  return /^(?:\.{1,2}\/|\/)/.test(specifier) ? 'style-relative' : 'style-package';
}

function extractStyles(content) {
  const result = [];
  const directive = /@(import|use|forward)\s+(?:url\(\s*)?(?:(["'])(.*?)\2|([^\s);]+))\s*\)?/g;
  for (const match of content.matchAll(directive)) {
    const specifier = (match[3] || match[4] || '').trim();
    if (!specifier || specifier.includes('#{') || /^\$/.test(specifier)) continue;
    result.push({ kind: styleReferenceKind(specifier), specifier });
  }
  return result;
}

export function extractDependencyImports(filePath, content) {
  const source = String(content || '');
  const language = dependencyLanguage(filePath);
  if (language === 'Python') return extractPython(source);
  if (['JavaScript', 'TypeScript', 'Vue', 'Svelte'].includes(language)) return extractJavaScript(source);
  if (language === 'Go') return extractGo(source);
  if (language === 'Rust') return extractRust(source);
  if (language === 'Lua') return [...extractLua(source), ...extractLocalFileReferences(source)];
  if (language === 'Ruby') return [...extractRuby(source), ...extractLocalFileReferences(source)];
  if (language === 'Notebook') return extractNotebook(source);
  if (language === 'YAML' || language === 'Shell') return extractLocalFileReferences(source);

  if (language === 'Java' || language === 'Kotlin') return extractJava(source);
  if (language === 'C/C++') return extractCpp(source);
  if (language === 'Styles') return extractStyles(source);
  return extractLocalFileReferences(source);
}

function hasObviousIncompleteSyntax(language, source, imports) {
  if (['JavaScript', 'TypeScript', 'Vue', 'Svelte'].includes(language)) {
    for (const match of source.matchAll(/\b(?:require|import)\s*\(\s*([^\n\r)]*)/g)) {
      const argument = match[1].trim();
      if (/^["'][^"']*["']\s*$/.test(argument)) continue;
      if (/^`[^`]*`\s*$/.test(argument) && !argument.includes('${')) continue;
      return true;
    }
    if (/\b(?:require\.context|require\.resolveWeak)\s*\(/.test(source)) return true;
    if (/\b(?:import|export)\b[^;\n]*\bfrom\s+(?!["'])/.test(source)) return true;
  }
  if (language === 'Python') {
    if (/\b(?:__import__|import_module)\s*\(\s*(?!["'])/.test(source)) return true;
    if (/^\s*(?:from|import)\b[^\n]*(?:\\\s*$|;\s*(?:from|import)\b)/m.test(source)) return true;
    if (/^\s*from\s+[.\w]+\s+import\s*\(\s*(?:#.*)?$/m.test(source)) return true;
  }
  if (language === 'Go' && /^\s*import\s+(?!\(|["'])\S+/m.test(source)) return true;
  if (language === 'Rust') {
    if (/^\s*#\s*\[\s*path\s*=/m.test(source)) return true;
    if (/\binclude(?:_str|_bytes)?!\s*\(\s*(?!["'])/.test(source)) return true;
    if (imports.some((item) => item.kind === 'rust-use' && item.specifier.includes('{'))) return true;
  }
  if (language === 'Lua' && /\brequire\s*(?:\(\s*)?(?!["'])/.test(source)) return true;
  if (language === 'Ruby') {
    if (/^\s*(?:require|require_relative|load)\s+(?!["'])/m.test(source)) return true;
    if (imports.some((item) => item.kind.startsWith('ruby-') && item.specifier.includes('#{'))) return true;
  }
  if (language === 'Notebook') {
    try { JSON.parse(source); } catch { return true; }
  }
  if (language === 'Java' || language === 'Kotlin') {
    if (imports.some((item) => item.kind === 'java-package-wildcard')) return true;
    const importLines = source.match(/^\s*import\s+[^\n\r]+/gm) || [];
    if (importLines.length !== imports.length) return true;
  }
  if (language === 'C/C++') {
    const includeLines = source.match(/^\s*#\s*include\b[^\n\r]*/gm) || [];
    if (includeLines.length !== imports.length) return true;
  }
  if (language === 'Styles') {
    const directives = source.match(/@(import|use|forward)\b/g) || [];
    if (directives.length !== imports.length) return true;
    if (/@import\b[^;\n]*,/.test(source)) return true;
  }
  return false;
}

function compactImport(imported) {
  const next = { kind: imported.kind, specifier: String(imported.specifier || '').trim() };
  if (Number.isInteger(imported.level) && imported.level > 0) next.level = imported.level;
  if (Array.isArray(imported.names) && imported.names.length) {
    next.names = [...new Set(imported.names.map((name) => String(name || '').trim()).filter(Boolean))].slice(0, 80);
  }
  return next;
}

export function scanDependencyFile(filePath, content, { maxImports = 320 } = {}) {
  const seen = new Set();
  const imports = [];
  const extracted = extractDependencyImports(filePath, content);
  const incompleteSyntax = hasObviousIncompleteSyntax(dependencyLanguage(filePath), String(content || ''), extracted);
  let dropped = false;
  for (const imported of extracted) {
    const normalized = compactImport(imported);
    if (!normalized.specifier && normalized.kind !== 'python-relative') { dropped = true; continue; }
    if (normalized.specifier.length > 500 || /[\u0000-\u001f]/.test(normalized.specifier)) { dropped = true; continue; }
    if ((normalized.names || []).some((name) => name.length > 200 || /[\u0000-\u001f]/.test(name))) { dropped = true; continue; }
    if (Array.isArray(imported.names) && imported.names.length > (normalized.names || []).length) dropped = true;
    const key = `${normalized.kind}\0${normalized.specifier}\0${normalized.level || 0}\0${(normalized.names || []).join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (imports.length < maxImports) imports.push(normalized);
  }
  return {
    path: String(filePath || ''),
    imports,
    ...(dropped || incompleteSyntax || seen.size > imports.length || !hasCompleteDependencyRelationSupport(filePath)
      ? { truncated: true }
      : {}),
  };
}
