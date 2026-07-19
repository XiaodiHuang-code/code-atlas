import path from 'path';
import {
  dependencyLanguage as scannedDependencyLanguage,
  extractDependencyImports,
  isDependencySourcePath,
} from '../../shared/analysis/dependencyScanner.js';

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
const MAX_TYPESCRIPT_CONFIGS = 1_000;
const MAX_TYPESCRIPT_ALIASES = 10_000;
const MAX_TYPESCRIPT_ALIAS_TARGETS = 16;
const MAX_TYPESCRIPT_ALIAS_LENGTH = 500;

function normalizePath(filePath) {
  return filePath.replaceAll('\\', '/').replace(/^\.\//, '');
}

export function dependencyLanguage(filePath) {
  return scannedDependencyLanguage(filePath);
}

export function isDependencySource(filePath) {
  return isDependencySourcePath(normalizePath(filePath));
}

function parseJsonConfig(content) {
  let withoutComments = '';
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    const next = content[index + 1];
    if (lineComment) {
      if (character === '\n') { lineComment = false; withoutComments += character; }
      continue;
    }
    if (blockComment) {
      if (character === '*' && next === '/') { blockComment = false; index += 1; }
      continue;
    }
    if (inString) {
      withoutComments += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') { inString = true; withoutComments += character; continue; }
    if (character === '/' && next === '/') { lineComment = true; index += 1; continue; }
    if (character === '/' && next === '*') { blockComment = true; index += 1; continue; }
    withoutComments += character;
  }

  let normalized = '';
  inString = false;
  escaped = false;
  for (let index = 0; index < withoutComments.length; index += 1) {
    const character = withoutComments[index];
    if (inString) {
      normalized += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') { inString = true; normalized += character; continue; }
    if (character === ',') {
      let cursor = index + 1;
      while (/\s/.test(withoutComments[cursor] || '')) cursor += 1;
      if (withoutComments[cursor] === '}' || withoutComments[cursor] === ']') continue;
    }
    normalized += character;
  }
  return JSON.parse(normalized.replace(/^\uFEFF/, ''));
}

function buildTypeScriptConfigMap(allPaths, contentByPath) {
  const configPaths = allPaths
    .filter((filePath) => /(?:^|\/)(?:tsconfig|jsconfig)\.json$/.test(filePath))
    .sort((left, right) => {
      const leftRank = posix.basename(left) === 'tsconfig.json' ? 0 : 1;
      const rightRank = posix.basename(right) === 'tsconfig.json' ? 0 : 1;
      return leftRank - rightRank || left.localeCompare(right);
    });
  const byRoot = new Map();
  let truncated = configPaths.length > MAX_TYPESCRIPT_CONFIGS;
  let aliasCount = 0;
  const issues = [];
  const issue = (path, reason) => {
    if (issues.length < 100) issues.push({ path, reason });
  };
  for (const configPath of configPaths.slice(0, MAX_TYPESCRIPT_CONFIGS)) {
    const root = posix.dirname(configPath);
    if (byRoot.has(root)) continue;
    if (!contentByPath.has(configPath)) { truncated = true; issue(configPath, 'missing-content'); continue; }
    try {
      const config = parseJsonConfig(contentByPath.get(configPath));
      if (config?.extends) { truncated = true; issue(configPath, 'extends-not-resolved'); }
      if (Array.isArray(config?.references) && config.references.length) {
        truncated = true;
        issue(configPath, 'project-references-not-resolved');
      }
      const compilerOptions = config?.compilerOptions && typeof config.compilerOptions === 'object'
        ? config.compilerOptions
        : {};
      if (typeof compilerOptions.baseUrl === 'string' && compilerOptions.baseUrl.length > MAX_TYPESCRIPT_ALIAS_LENGTH) {
        truncated = true;
        issue(configPath, 'base-url-too-long');
      }
      const baseUrl = typeof compilerOptions.baseUrl === 'string' && compilerOptions.baseUrl.length <= MAX_TYPESCRIPT_ALIAS_LENGTH
        ? compilerOptions.baseUrl
        : '';
      const baseRoot = posix.normalize([root === '.' ? '' : root, baseUrl].filter(Boolean).join('/') || '.');
      const rawPaths = compilerOptions.paths && typeof compilerOptions.paths === 'object' && !Array.isArray(compilerOptions.paths)
        ? compilerOptions.paths
        : {};
      const aliases = [];
      for (const pattern of Object.keys(rawPaths).sort()) {
        if (aliasCount >= MAX_TYPESCRIPT_ALIASES) { truncated = true; break; }
        const targets = rawPaths[pattern];
        if (typeof pattern !== 'string' || pattern.length > MAX_TYPESCRIPT_ALIAS_LENGTH
          || !Array.isArray(targets) || pattern.split('*').length > 2) {
          truncated = true;
          continue;
        }
        const retainedTargets = targets
          .filter((target) => typeof target === 'string' && target.length <= MAX_TYPESCRIPT_ALIAS_LENGTH)
          .slice(0, MAX_TYPESCRIPT_ALIAS_TARGETS);
        if (retainedTargets.length < targets.length) truncated = true;
        if (!retainedTargets.length) continue;
        const star = pattern.indexOf('*');
        aliases.push({
          pattern,
          prefix: star < 0 ? pattern : pattern.slice(0, star),
          suffix: star < 0 ? '' : pattern.slice(star + 1),
          wildcard: star >= 0,
          targets: retainedTargets,
        });
        aliasCount += 1;
      }
      // TypeScript chooses exact keys first, then the wildcard pattern with the
      // longest literal prefix before `*`. Stable suffix/name tie-breakers keep
      // the resolver deterministic without changing that specificity rule.
      aliases.sort((left, right) => (
        Number(left.wildcard) - Number(right.wildcard)
        || right.prefix.length - left.prefix.length
        || right.suffix.length - left.suffix.length
        || left.pattern.localeCompare(right.pattern)
      ));
      byRoot.set(root, {
        path: configPath,
        root,
        baseRoot,
        baseUrlConfigured: typeof compilerOptions.baseUrl === 'string',
        aliases,
      });
    } catch {
      truncated = true;
      issue(configPath, 'invalid-jsonc');
    }
  }
  return { byRoot, truncated, configCount: byRoot.size, aliasCount, issues };
}

function buildModuleMaps(files, allPaths, contentByPath) {
  const python = new Map();
  const java = new Map();
  const goDirectories = new Map();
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
    if (ext === '.go' && !filePath.endsWith('_test.go')) {
      const directory = posix.dirname(filePath);
      const normalizedDirectory = directory === '.' ? '' : directory;
      if (!goDirectories.has(normalizedDirectory)) goDirectories.set(normalizedDirectory, filePath);
    }
  }
  const javaSuffixes = new Map();
  for (const [moduleName, target] of java) {
    const parts = moduleName.split('.');
    for (let index = 0; index < parts.length; index += 1) {
      const suffix = parts.slice(index).join('.');
      if (!javaSuffixes.has(suffix)) javaSuffixes.set(suffix, target);
    }
  }
  return {
    python,
    java,
    javaSuffixes,
    goDirectories,
    typeScript: buildTypeScriptConfigMap(allPaths, contentByPath),
  };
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

function nearestTypeScriptConfig(filePath, maps) {
  let directory = posix.dirname(filePath);
  while (true) {
    if (maps.typeScript.byRoot.has(directory)) return maps.typeScript.byRoot.get(directory);
    if (directory === '.') return null;
    directory = posix.dirname(directory);
  }
}

function matchTypeScriptAlias(alias, specifier) {
  if (!alias.wildcard) return specifier === alias.pattern ? '' : null;
  if (!specifier.startsWith(alias.prefix) || !specifier.endsWith(alias.suffix)) return null;
  const end = specifier.length - alias.suffix.length;
  if (end < alias.prefix.length) return null;
  return specifier.slice(alias.prefix.length, end);
}

function resolveTypeScriptAlias(filePath, specifier, fileSet, maps) {
  const config = nearestTypeScriptConfig(filePath, maps);
  if (!config) return { matched: false, target: null };
  for (const alias of config.aliases) {
    const wildcardValue = matchTypeScriptAlias(alias, specifier);
    if (wildcardValue === null) continue;
    for (const targetPattern of alias.targets) {
      const targetPath = alias.wildcard ? targetPattern.replace('*', wildcardValue) : targetPattern;
      const target = resolveFileCandidate(posix.join(config.baseRoot, targetPath), fileSet);
      if (target) return { matched: true, target };
    }
    return { matched: true, target: null };
  }
  if (config.baseUrlConfigured) {
    const target = resolveFileCandidate(posix.join(config.baseRoot, specifier), fileSet);
    if (target) return { matched: true, target };
  }
  return { matched: false, target: null };
}

function matchesTypeScriptAlias(filePath, specifier, maps) {
  const config = nearestTypeScriptConfig(filePath, maps);
  return Boolean(config?.aliases.some((alias) => matchTypeScriptAlias(alias, specifier) !== null));
}

function resolveJavaScript(filePath, specifier, fileSet, maps, contentByPath) {
  if (specifier.startsWith('.')) return resolveFileCandidate(posix.join(posix.dirname(filePath), specifier), fileSet);
  const configuredAlias = resolveTypeScriptAlias(filePath, specifier, fileSet, maps);
  if (configuredAlias.matched) return configuredAlias.target;
  if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    const rest = specifier.slice(2);
    const manifest = nearestManifest(filePath, 'package.json', contentByPath);
    const packageRoot = manifest?.directory || '';
    const rooted = (suffix) => [packageRoot, suffix].filter(Boolean).join('/');
    return resolveFileCandidate(rooted(`src/${rest}`), fileSet)
      || resolveFileCandidate(rooted(rest), fileSet)
      || resolveFileCandidate(`src/${rest}`, fileSet)
      || resolveFileCandidate(rest, fileSet);
  }
  return null;
}

function nearestManifest(filePath, manifestName, contentByPath) {
  let directory = posix.dirname(filePath);
  while (true) {
    const manifestPath = directory === '.' ? manifestName : posix.join(directory, manifestName);
    if (contentByPath.has(manifestPath)) return { directory: directory === '.' ? '' : directory, manifestPath };
    if (directory === '.') return null;
    directory = posix.dirname(directory);
  }
}

function goModuleForFile(filePath, contentByPath) {
  const manifest = nearestManifest(filePath, 'go.mod', contentByPath)
    || (contentByPath.has('go.mod') ? { directory: '', manifestPath: 'go.mod' } : null);
  if (!manifest) return null;
  const moduleName = contentByPath.get(manifest.manifestPath)?.match(/^module\s+(\S+)/m)?.[1];
  return moduleName ? { name: moduleName, root: manifest.directory } : null;
}

function isWithinGoModule(filePath, specifier, contentByPath) {
  const module = goModuleForFile(filePath, contentByPath);
  return Boolean(module && (specifier === module.name || specifier.startsWith(`${module.name}/`)));
}

function resolveGo(filePath, specifier, maps, contentByPath) {
  const module = goModuleForFile(filePath, contentByPath);
  if (!module || (specifier !== module.name && !specifier.startsWith(`${module.name}/`))) return null;
  const relativeDirectory = specifier.slice(module.name.length).replace(/^\//, '');
  const directory = [module.root, relativeDirectory].filter(Boolean).join('/');
  return maps.goDirectories.get(directory) || null;
}

function rustCrateSourceRoot(filePath, contentByPath) {
  const manifest = nearestManifest(filePath, 'Cargo.toml', contentByPath);
  if (manifest) return [manifest.directory, 'src'].filter(Boolean).join('/');
  const segments = filePath.split('/');
  const sourceIndex = segments.lastIndexOf('src');
  return sourceIndex >= 0 ? segments.slice(0, sourceIndex + 1).join('/') : posix.dirname(filePath);
}

function resolveRust(filePath, imported, fileSet, contentByPath) {
  if (imported.kind === 'rust-mod') {
    return resolveFileCandidate(posix.join(posix.dirname(filePath), imported.specifier), fileSet)
      || resolveFileCandidate(posix.join(posix.dirname(filePath), imported.specifier, 'mod'), fileSet);
  }
  const specifier = imported.specifier
    .replace(/\{.*$/, '')
    .replace(/::\*$/, '')
    .replace(/\s+as\s+[A-Za-z_]\w*$/, '')
    .trim();
  const parts = specifier.split('::').filter(Boolean);
  let base;
  let floor;
  if (parts[0] === 'crate') {
    const root = rustCrateSourceRoot(filePath, contentByPath).split('/').filter(Boolean);
    base = [...root, ...parts.slice(1)];
    floor = root.length;
  } else if (parts[0] === 'self') {
    const root = posix.dirname(filePath).split('/').filter(Boolean);
    base = [...root, ...parts.slice(1)];
    floor = root.length;
  } else if (parts[0] === 'super') {
    let directory = posix.dirname(filePath);
    let partIndex = 0;
    while (parts[partIndex] === 'super') {
      directory = posix.dirname(directory);
      partIndex += 1;
    }
    const root = directory.split('/').filter(Boolean);
    base = [...root, ...parts.slice(partIndex)];
    floor = root.length;
  }
  else return null;
  while (base.length >= floor) {
    const candidate = resolveFileCandidate(base.join('/'), fileSet) || resolveFileCandidate(`${base.join('/')}/mod`, fileSet);
    if (candidate && candidate !== filePath) return candidate;
    if (base.length === floor) {
      const crateRoot = base.join('/');
      for (const entry of ['lib.rs', 'main.rs']) {
        const rootFile = posix.join(crateRoot, entry);
        if (fileSet.has(rootFile) && rootFile !== filePath) return rootFile;
      }
      break;
    }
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

function resolveStyle(filePath, imported, fileSet) {
  if (imported.kind !== 'style-relative') return null;
  const specifier = imported.specifier.replace(/[?#].*$/, '');
  const base = posix.join(posix.dirname(filePath), specifier);
  const direct = resolveFileCandidate(base, fileSet);
  if (direct) return direct;
  const directory = posix.dirname(base);
  const basename = posix.basename(base);
  return resolveFileCandidate(posix.join(directory, `_${basename}`), fileSet);
}

function resolveImport(filePath, imported, fileSet, maps, contentByPath) {
  const language = dependencyLanguage(filePath);
  if (language === 'Python') return resolvePython(filePath, imported, fileSet, maps);
  if (language === 'Notebook' && imported.kind.startsWith('python-')) {
    return resolvePython(filePath, imported, fileSet, maps);
  }
  if (['JavaScript', 'TypeScript', 'Vue', 'Svelte'].includes(language)) {
    return resolveJavaScript(filePath, imported.specifier, fileSet, maps, contentByPath);
  }
  if (language === 'Go') return resolveGo(filePath, imported.specifier, maps, contentByPath);
  if (language === 'Rust') return resolveRust(filePath, imported, fileSet, contentByPath);
  if (language === 'Lua' && imported.kind === 'lua-require') return resolveLua(filePath, imported.specifier, fileSet);
  if (language === 'Ruby' && imported.kind.startsWith('ruby-')) return resolveRuby(filePath, imported, fileSet);
  if (language === 'Java' || language === 'Kotlin') {
    if (imported.kind === 'java-package-wildcard') return null;
    if (maps.java.has(imported.specifier)) return maps.java.get(imported.specifier);
    return maps.javaSuffixes.get(imported.specifier) || null;
  }
  if (language === 'C/C++') {
    if (imported.kind === 'include-system') return resolveFileCandidate(imported.specifier, fileSet);
    return resolveFileCandidate(posix.join(posix.dirname(filePath), imported.specifier), fileSet)
      || resolveFileCandidate(imported.specifier, fileSet);
  }
  if (language === 'Styles') return resolveStyle(filePath, imported, fileSet);
  if (imported.kind === 'local-file') {
    const specifier = imported.specifier.replace(/^~\//, '');
    return resolveFileCandidate(posix.join(posix.dirname(filePath), specifier), fileSet)
      || resolveFileCandidate(specifier.replace(/^\.\//, ''), fileSet);
  }
  return null;
}

function isLocalLooking(imported, language, filePath, contentByPath, maps) {
  const specifier = imported.specifier;
  if (specifier.startsWith('.') || specifier.startsWith('@/') || specifier.startsWith('~/') || specifier.startsWith('#')) return true;
  if (['JavaScript', 'TypeScript', 'Vue', 'Svelte'].includes(language)
    && matchesTypeScriptAlias(filePath, specifier, maps)) return true;
  if (language === 'Go' && isWithinGoModule(filePath, specifier, contentByPath)) return true;
  if (language === 'Rust' && imported.kind === 'rust-use'
    && /^(?:crate|self|super)(?:::|$)/.test(specifier)) return true;
  if (language === 'C/C++' && imported.kind === 'include-local') return true;
  if (language === 'Styles' && imported.kind === 'style-relative') return true;
  if (imported.kind === 'rust-mod') return true;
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

  function begin(node) {
    indexes.set(node, index);
    low.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);
  }

  for (const start of files) {
    if (indexes.has(start)) continue;
    begin(start);
    const traversal = [{
      node: start,
      parent: null,
      neighbors: dependencies[start] || [],
      nextIndex: 0,
    }];

    while (traversal.length) {
      const frame = traversal[traversal.length - 1];
      if (frame.nextIndex < frame.neighbors.length) {
        const next = frame.neighbors[frame.nextIndex];
        frame.nextIndex += 1;
        if (!indexes.has(next)) {
          begin(next);
          traversal.push({
            node: next,
            parent: frame.node,
            neighbors: dependencies[next] || [],
            nextIndex: 0,
          });
        } else if (onStack.has(next)) {
          low.set(frame.node, Math.min(low.get(frame.node), indexes.get(next)));
        }
        continue;
      }

      traversal.pop();
      if (frame.parent !== null) {
        low.set(frame.parent, Math.min(low.get(frame.parent), low.get(frame.node)));
      }
      if (low.get(frame.node) !== indexes.get(frame.node)) continue;

      const component = [];
      let current;
      do {
        current = stack.pop();
        onStack.delete(current);
        component.push(current);
      } while (current !== frame.node);
      if (component.length > 1) cycles.push(component.sort());
    }
  }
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
  const normalizedAllFiles = [...new Set(allFiles.map(normalizePath).filter(Boolean))].sort();
  const files = normalizedAllFiles.filter(isDependencySource);
  const fileSet = new Set(files);
  const contentByPath = new Map(codeFiles.map((file) => [normalizePath(file.path), file.content || '']));
  const scansByPath = new Map((options.dependencyScans || []).map((scan) => [normalizePath(scan.path), scan]));
  const maps = buildModuleMaps(files, normalizedAllFiles, contentByPath);
  const dependencies = Object.fromEntries(files.map((file) => [file, []]));
  const externalDependencies = {};
  const unresolvedImports = {};
  const fileInfos = [];

  for (const filePath of files) {
    const scan = scansByPath.get(filePath);
    if (!contentByPath.has(filePath) && !scan) continue;
    const content = contentByPath.get(filePath) || '';
    const imports = scan && (!scan.truncated || !contentByPath.has(filePath))
      ? scan.imports
      : extractDependencyImports(filePath, content);
    const targets = new Set();
    const external = new Set();
    const unresolved = new Set();
    const language = dependencyLanguage(filePath);

    for (const imported of imports) {
      const target = resolveImport(filePath, imported, fileSet, maps, contentByPath);
      if (target && target !== filePath) targets.add(target);
      else if (isLocalLooking(imported, language, filePath, contentByPath, maps)) unresolved.add(imported.specifier || '(relative import)');
      else external.add(imported.specifier);
    }

    dependencies[filePath] = [...targets].sort();
    if (external.size) externalDependencies[filePath] = [...external].sort();
    if (unresolved.size) unresolvedImports[filePath] = [...unresolved].sort();
    // A compact dependency scan proves relationship participation, not that the
    // file body was deeply read. Keep symbol/file-detail facts limited to files
    // whose content is actually present.
    if (contentByPath.has(filePath)) fileInfos.push(fileInfo(filePath, content, imports));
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
      analyzedFileCount: files.filter((file) => contentByPath.has(file) || scansByPath.has(file)).length,
      edgeCount,
      externalCount,
      unresolvedCount,
      cycleCount: cycles.length,
      languages,
      truncated: Boolean(options.truncated) || maps.typeScript.truncated,
      resolverDiagnostics: {
        typeScriptConfigCount: maps.typeScript.configCount,
        typeScriptAliasCount: maps.typeScript.aliasCount,
        typeScriptConfigTruncated: maps.typeScript.truncated,
        typeScriptConfigIssues: maps.typeScript.issues,
      },
    },
  };
}

export function buildDependencyGraphFromScans(allFiles, dependencyScans, codeFiles = [], options = {}) {
  return buildDependencyGraph(allFiles, codeFiles, { ...options, dependencyScans });
}
