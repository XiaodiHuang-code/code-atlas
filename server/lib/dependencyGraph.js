import path from 'path';

const posix = path.posix;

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
  ['.proto', 'Protocol Buffers'], ['.sol', 'Solidity'],
  ['.ipynb', 'Notebook'],
]);

const RESOLVE_EXTENSIONS = [...LANGUAGE_BY_EXT.keys(), '.json'];
const IGNORED_SEGMENTS = new Set([
  'node_modules', 'vendor', 'vendors', 'dist', 'build', 'coverage', '.next', '.nuxt',
  '.git', '.venv', 'venv', '__pycache__', 'target', 'out', 'generated',
]);

function normalizePath(filePath) {
  return filePath.replaceAll('\\', '/').replace(/^\.\//, '');
}

export function dependencyLanguage(filePath) {
  return LANGUAGE_BY_EXT.get(posix.extname(filePath).toLowerCase()) || null;
}

export function isDependencySource(filePath) {
  const normalized = normalizePath(filePath);
  if (!dependencyLanguage(normalized)) return false;
  if (normalized.split('/').some((part) => IGNORED_SEGMENTS.has(part))) return false;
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
  addMatches(result, content, /^\s*use\s+([^;]+);/gm, 'rust-use');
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

function extractImports(filePath, content) {
  const language = dependencyLanguage(filePath);
  if (language === 'Python') return extractPython(content);
  if (['JavaScript', 'TypeScript', 'Vue', 'Svelte'].includes(language)) return extractJavaScript(content);
  if (language === 'Go') return extractGo(content);
  if (language === 'Rust') return extractRust(content);
  if (language === 'Lua') return [...extractLua(content), ...extractLocalFileReferences(content)];
  if (language === 'Ruby') return [...extractRuby(content), ...extractLocalFileReferences(content)];
  if (language === 'Notebook') return extractNotebook(content);
  if (language === 'YAML' || language === 'Shell') return extractLocalFileReferences(content);

  const result = [];
  if (language === 'Java' || language === 'Kotlin') {
    addMatches(result, content, /^\s*import\s+([\w.]+)(?:\.\*)?\s*;?/gm, 'java');
  } else if (language === 'C/C++') {
    addMatches(result, content, /^\s*#\s*include\s*["<]([^">]+)[">]/gm, 'include');
  } else if (language === 'Styles') {
    addMatches(result, content, /@(?:import|use|forward)\s+(?:url\()?\s*["']([^"']+)["']/g, 'style');
  }
  return [...result, ...extractLocalFileReferences(content)];
}

function buildModuleMaps(files) {
  const python = new Map();
  const java = new Map();
  for (const filePath of files) {
    const ext = posix.extname(filePath);
    if (ext === '.py' || ext === '.pyi') {
      const withoutExt = filePath.slice(0, -ext.length);
      const variants = [withoutExt, withoutExt.replace(/\/__init__$/, '')];
      for (const variant of variants) {
        const moduleName = variant.replaceAll('/', '.');
        python.set(moduleName, filePath);
        for (const root of ['src.', 'lib.', 'python.']) {
          if (moduleName.startsWith(root)) python.set(moduleName.slice(root.length), filePath);
        }
      }
    }
    if (ext === '.java' || ext === '.kt' || ext === '.kts') {
      const withoutExt = filePath.slice(0, -ext.length).replaceAll('/', '.');
      java.set(withoutExt, filePath);
      const marker = withoutExt.match(/(?:^|\.)(?:java|kotlin)\.(.+)$/);
      if (marker) java.set(marker[1], filePath);
    }
  }
  return { python, java };
}

function resolveFileCandidate(base, fileSet) {
  const clean = posix.normalize(base).replace(/^\.\//, '');
  const candidates = [clean];
  for (const ext of RESOLVE_EXTENSIONS) candidates.push(`${clean}${ext}`);
  for (const ext of RESOLVE_EXTENSIONS) candidates.push(`${clean}/index${ext}`);
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function resolvePython(filePath, imported, fileSet, maps) {
  if (imported.kind === 'python-relative') {
    const dirParts = posix.dirname(filePath).split('/').filter(Boolean);
    const keep = Math.max(0, dirParts.length - Math.max(0, imported.level - 1));
    const baseDir = dirParts.slice(0, keep).join('/');
    const modulePath = imported.specifier.replaceAll('.', '/');
    const base = [baseDir, modulePath].filter(Boolean).join('/');
    // `from .package import module` 优先指向实际子模块；否则 package 的
    // __init__.py 会吞掉依赖，且在 __init__.py 自身中会被误报为未解析。
    for (const name of imported.names || []) {
      const named = resolveFileCandidate([base, name].filter(Boolean).join('/'), fileSet);
      if (named && named !== filePath) return named;
    }
    const direct = resolveFileCandidate(base, fileSet) || resolveFileCandidate(`${base}/__init__`, fileSet);
    if (direct && direct !== filePath) return direct;
    return null;
  }

  const parts = imported.specifier.split('.');
  for (let index = parts.length; index > 0; index -= 1) {
    const resolved = maps.python.get(parts.slice(0, index).join('.'));
    if (resolved && resolved !== filePath) return resolved;
  }
  return null;
}

function resolveJavaScript(filePath, specifier, fileSet) {
  if (specifier.startsWith('.')) return resolveFileCandidate(posix.join(posix.dirname(filePath), specifier), fileSet);
  if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    const rest = specifier.slice(2);
    return resolveFileCandidate(`src/${rest}`, fileSet) || resolveFileCandidate(rest, fileSet);
  }
  return null;
}

function resolveGo(specifier, fileSet, contentByPath) {
  const moduleName = contentByPath.get('go.mod')?.match(/^module\s+(.+)$/m)?.[1]?.trim();
  if (!moduleName || !specifier.startsWith(moduleName)) return null;
  const dir = specifier.slice(moduleName.length).replace(/^\//, '');
  return [...fileSet].find((candidate) => posix.dirname(candidate) === dir && candidate.endsWith('.go') && !candidate.endsWith('_test.go')) || null;
}

function resolveRust(filePath, imported, fileSet) {
  if (imported.kind === 'rust-mod') {
    return resolveFileCandidate(posix.join(posix.dirname(filePath), imported.specifier), fileSet)
      || resolveFileCandidate(posix.join(posix.dirname(filePath), imported.specifier, 'mod'), fileSet);
  }
  const specifier = imported.specifier.replace(/\{.*$/, '').replace(/::\*$/, '').trim();
  const parts = specifier.split('::').filter(Boolean);
  let base;
  if (parts[0] === 'crate') base = ['src', ...parts.slice(1)];
  else if (parts[0] === 'self') base = [posix.dirname(filePath), ...parts.slice(1)];
  else if (parts[0] === 'super') base = [posix.dirname(posix.dirname(filePath)), ...parts.slice(1)];
  else return null;
  while (base.length > 0) {
    const candidate = resolveFileCandidate(base.join('/'), fileSet) || resolveFileCandidate(`${base.join('/')}/mod`, fileSet);
    if (candidate && candidate !== filePath) return candidate;
    base.pop();
  }
  return null;
}

function resolveLua(filePath, specifier, fileSet) {
  const modulePath = specifier.replaceAll('.', '/');
  const localDir = posix.dirname(filePath);
  for (const base of [
    posix.join(localDir, modulePath),
    modulePath,
    `lua/${modulePath}`,
    posix.join(localDir, modulePath, 'init'),
    `${modulePath}/init`,
    `lua/${modulePath}/init`,
  ]) {
    const resolved = resolveFileCandidate(base, fileSet);
    if (resolved && resolved !== filePath) return resolved;
  }
  return null;
}

function resolveRuby(filePath, imported, fileSet) {
  const specifier = imported.specifier;
  if (imported.kind === 'ruby-relative') {
    return resolveFileCandidate(posix.join(posix.dirname(filePath), specifier), fileSet);
  }
  return resolveFileCandidate(specifier, fileSet)
    || resolveFileCandidate(`lib/${specifier}`, fileSet);
}

function resolveImport(filePath, imported, fileSet, maps, contentByPath) {
  const language = dependencyLanguage(filePath);
  if (language === 'Python') return resolvePython(filePath, imported, fileSet, maps);
  if (language === 'Notebook' && imported.kind.startsWith('python-')) {
    return resolvePython(filePath, imported, fileSet, maps);
  }
  if (['JavaScript', 'TypeScript', 'Vue', 'Svelte'].includes(language)) {
    return resolveJavaScript(filePath, imported.specifier, fileSet);
  }
  if (language === 'Go') return resolveGo(imported.specifier, fileSet, contentByPath);
  if (language === 'Rust') return resolveRust(filePath, imported, fileSet);
  if (language === 'Lua' && imported.kind === 'lua-require') return resolveLua(filePath, imported.specifier, fileSet);
  if (language === 'Ruby' && imported.kind.startsWith('ruby-')) return resolveRuby(filePath, imported, fileSet);
  if (language === 'Java' || language === 'Kotlin') {
    if (maps.java.has(imported.specifier)) return maps.java.get(imported.specifier);
    for (const [moduleName, target] of maps.java) {
      if (moduleName.endsWith(imported.specifier)) return target;
    }
    return null;
  }
  if (language === 'C/C++' || language === 'Styles') {
    return resolveFileCandidate(posix.join(posix.dirname(filePath), imported.specifier), fileSet)
      || resolveFileCandidate(imported.specifier, fileSet);
  }
  if (imported.kind === 'local-file') {
    const specifier = imported.specifier.replace(/^~\//, '');
    return resolveFileCandidate(posix.join(posix.dirname(filePath), specifier), fileSet)
      || resolveFileCandidate(specifier.replace(/^\.\//, ''), fileSet);
  }
  return null;
}

function isLocalLooking(imported, language) {
  const specifier = imported.specifier;
  if (specifier.startsWith('.') || specifier.startsWith('@/') || specifier.startsWith('~/')) return true;
  if (language === 'C/C++' || language === 'Styles' || imported.kind === 'rust-mod') return true;
  if (language === 'Python' && imported.kind === 'python-relative') return true;
  if (language === 'Ruby' && imported.kind === 'ruby-relative') return true;
  if (imported.kind === 'local-file') return true;
  return false;
}

function findCycles(files, dependencies) {
  let index = 0;
  const stack = [];
  const onStack = new Set();
  const indexes = new Map();
  const low = new Map();
  const cycles = [];

  function visit(node) {
    indexes.set(node, index);
    low.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);

    for (const next of dependencies[node] || []) {
      if (!indexes.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node), low.get(next)));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node), indexes.get(next)));
      }
    }

    if (low.get(node) === indexes.get(node)) {
      const component = [];
      let current;
      do {
        current = stack.pop();
        onStack.delete(current);
        component.push(current);
      } while (current !== node);
      if (component.length > 1) cycles.push(component.sort());
    }
  }

  for (const file of files) if (!indexes.has(file)) visit(file);
  return cycles;
}

function fileInfo(filePath, content, imports) {
  const functions = [...content.matchAll(/(?:function|def|fn|func)\s+(?:[A-Za-z_]\w*[.:])?([A-Za-z_]\w*)/g)].map((match) => match[1]).slice(0, 30);
  const classes = [...content.matchAll(/(?:class|interface|struct|trait)\s+([A-Za-z_]\w*)/g)].map((match) => match[1]).slice(0, 20);
  const exported = new Set();
  for (const match of content.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_]\w*)/g)) exported.add(match[1]);
  for (const match of content.matchAll(/(?:module\.exports\s*=|exports\.)([A-Za-z_]\w*)/g)) exported.add(match[1]);
  const pythonAll = content.match(/__all__\s*=\s*\[([\s\S]*?)\]/m)?.[1] || '';
  for (const match of pythonAll.matchAll(/["']([A-Za-z_]\w*)["']/g)) exported.add(match[1]);
  const publicSymbols = [...new Set([...classes, ...functions].filter((name) => !name.startsWith('_')))];
  const mainSymbols = [...exported, ...publicSymbols.filter((name) => !exported.has(name))].slice(0, 20);
  return {
    path: filePath,
    language: dependencyLanguage(filePath),
    imports: imports.map((item) => item.specifier).slice(0, 40),
    functions,
    classes,
    exports: [...exported].slice(0, 20),
    mainSymbols,
  };
}

export function buildDependencyGraph(allFiles, codeFiles, options = {}) {
  const files = allFiles.map(normalizePath).filter(isDependencySource).sort();
  const fileSet = new Set(files);
  const contentByPath = new Map(codeFiles.map((file) => [normalizePath(file.path), file.content || '']));
  const maps = buildModuleMaps(files);
  const dependencies = Object.fromEntries(files.map((file) => [file, []]));
  const externalDependencies = {};
  const unresolvedImports = {};
  const fileInfos = [];

  for (const filePath of files) {
    if (!contentByPath.has(filePath)) continue;
    const content = contentByPath.get(filePath);
    const imports = extractImports(filePath, content);
    const targets = new Set();
    const external = new Set();
    const unresolved = new Set();
    const language = dependencyLanguage(filePath);

    for (const imported of imports) {
      const target = resolveImport(filePath, imported, fileSet, maps, contentByPath);
      if (target && target !== filePath) targets.add(target);
      else if (isLocalLooking(imported, language)) unresolved.add(imported.specifier || '(relative import)');
      else external.add(imported.specifier);
    }

    dependencies[filePath] = [...targets].sort();
    if (external.size) externalDependencies[filePath] = [...external].sort();
    if (unresolved.size) unresolvedImports[filePath] = [...unresolved].sort();
    fileInfos.push(fileInfo(filePath, content, imports));
  }

  const cycles = findCycles(files, dependencies);
  const languages = {};
  for (const file of files) {
    const language = dependencyLanguage(file);
    languages[language] = (languages[language] || 0) + 1;
  }
  const edgeCount = Object.values(dependencies).reduce((sum, deps) => sum + deps.length, 0);
  const externalCount = Object.values(externalDependencies).reduce((sum, deps) => sum + deps.length, 0);
  const unresolvedCount = Object.values(unresolvedImports).reduce((sum, deps) => sum + deps.length, 0);

  return {
    files,
    dependencies,
    externalDependencies,
    unresolvedImports,
    cycles,
    fileInfos,
    stats: {
      fileCount: files.length,
      analyzedFileCount: files.filter((file) => contentByPath.has(file)).length,
      edgeCount,
      externalCount,
      unresolvedCount,
      cycleCount: cycles.length,
      languages,
      truncated: Boolean(options.truncated),
    },
  };
}
