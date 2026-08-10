import path from 'path';
import { isDependencySource } from './dependencyGraph.js';
import { AUTO_ARCHITECTURE_THRESHOLDS } from '../../shared/analysis/projectScale.js';

export const ARCHITECTURE_SCHEMA_VERSION = 6;
export const ARCHITECTURE_RESOLVER_VERSION = 'module-boundaries-v2';

const posix = path.posix;
const LARGE_PROJECT_THRESHOLDS = Object.freeze({
  fileCount: AUTO_ARCHITECTURE_THRESHOLDS.totalFiles,
  sourceFileCount: AUTO_ARCHITECTURE_THRESHOLDS.sourceFiles,
  moduleCount: AUTO_ARCHITECTURE_THRESHOLDS.modules,
  analyzedBytes: AUTO_ARCHITECTURE_THRESHOLDS.analyzedBytes,
  fileEdgeCount: AUTO_ARCHITECTURE_THRESHOLDS.fileEdges,
});
const DEPENDENCY_SECTIONS = Object.freeze([
  ['dependencies', 'runtime'],
  ['optionalDependencies', 'optional'],
  ['peerDependencies', 'peer'],
  ['devDependencies', 'development'],
]);
const UNSUPPORTED_MODULE_MANIFESTS = new Set([
  'BUILD', 'BUILD.bazel', 'CMakeLists.txt', 'Cargo.toml', 'Gemfile', 'MODULE.bazel',
  'Package.swift', 'WORKSPACE', 'WORKSPACE.bazel', 'build.gradle', 'build.gradle.kts',
  'composer.json', 'meson.build', 'mix.exs', 'pom.xml', 'pubspec.yaml', 'pyproject.toml',
  'settings.gradle', 'settings.gradle.kts',
]);
const FALLBACK_CONTAINER_DIRS = new Set([
  'app', 'apps', 'client', 'crates', 'lib', 'libs', 'modules', 'packages', 'plugins',
  'server', 'services', 'src', 'test', 'tests', 'tools',
]);
const MAX_EDGE_EVIDENCE = 24;
const MAX_COVERAGE_SAMPLE = 24;
const MAX_DIAGNOSTIC_SAMPLE = 100;
const MAX_CYCLE_MEMBER_SAMPLE = 32;
const MAX_WORKSPACE_PATTERNS = 256;
const MAX_WORKSPACE_PATTERN_LENGTH = 1024;
const MAX_WORKSPACE_EXPANSIONS = 256;
const MAX_BINS_PER_MANIFEST = 64;
const MAX_BIN_NAME_LENGTH = 256;
const MAX_BIN_PATH_LENGTH = 1024;
const MAX_MANIFEST_TARGET_DEPTH = 32;
const MAX_MANIFEST_TARGET_NODES = 4096;
const MAX_MANIFEST_TARGETS = 512;
const MAX_MANIFEST_TARGET_LENGTH = 4096;
const MAX_EXPORT_NAME_LENGTH = 1024;
export const ARCHITECTURE_RESOURCE_LIMITS = Object.freeze({
  files: 40_000,
  filePathBytes: 4 * 1024 * 1024,
  modules: 2_000,
  moduleEdges: 10_000,
  externalDependencies: 20_000,
  edgeEvidence: 50_000,
  workspaceMatchChecks: 100_000,
  manifestBins: 4_096,
  manifestBinBytes: 1024 * 1024,
  manifestExportTargets: 20_000,
  manifestExportBytes: 2 * 1024 * 1024,
});

const EMPTY_EVIDENCE_COUNTS = Object.freeze({ manifest: 0, file: 0, workspaceImport: 0 });

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizePath(value) {
  if (typeof value !== 'string') return '';
  const normalized = value.replaceAll('\\', '/').replace(/^\.\//, '');
  const clean = posix.normalize(normalized);
  if (!clean || clean === '.' || clean === '..' || clean.startsWith('../') || clean.startsWith('/')) return '';
  return clean;
}

function isUnsupportedModuleManifest(filePath) {
  const name = posix.basename(filePath);
  return UNSUPPORTED_MODULE_MANIFESTS.has(name)
    || /\.(?:csproj|fsproj|gemspec|sln|vbproj)$/i.test(name);
}

function uniqueSorted(values) {
  return [...new Set(values.filter(Boolean))].sort(compareText);
}

function ratio(part, total) {
  if (!total) return 1;
  return Math.round((part / total) * 1_000_000) / 1_000_000;
}

function byteLength(value) {
  return Buffer.byteLength(String(value || ''), 'utf8');
}

function moduleId(root) {
  return `module:${root}`;
}

function rootDepth(root) {
  return root === '.' ? 0 : root.split('/').length;
}

function baseName(root) {
  return root === '.' ? '(root)' : posix.basename(root);
}

function parseGoManifest(content) {
  const moduleName = content.match(/^\s*module\s+(\S+)\s*$/m)?.[1] || null;
  if (!moduleName) throw new Error('go.mod does not declare a module path');
  const dependencies = [];
  const replacements = new Map();
  let block = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    if (/^require\s*\($/.test(line)) { block = 'require'; continue; }
    if (/^replace\s*\($/.test(line)) { block = 'replace'; continue; }
    if (block && line === ')') { block = null; continue; }
    const requireMatch = block === 'require'
      ? line.match(/^(\S+)\s+(\S+)/)
      : line.match(/^require\s+(\S+)\s+(\S+)/);
    if (requireMatch) {
      dependencies.push({
        name: requireMatch[1],
        type: 'runtime',
        section: 'require',
        requestedVersion: requireMatch[2],
      });
      continue;
    }
    const replaceBody = block === 'replace' ? line : line.replace(/^replace\s+/, '');
    if (block !== 'replace' && replaceBody === line) continue;
    const replaceMatch = replaceBody.match(/^(\S+)(?:\s+\S+)?\s+=>\s+(\S+)(?:\s+\S+)?$/);
    if (replaceMatch) replacements.set(replaceMatch[1], replaceMatch[2]);
  }
  for (const [name, replacement] of replacements) {
    let dependency = dependencies.find((item) => item.name === name);
    if (!dependency) {
      dependency = {
        name,
        type: 'runtime',
        section: 'replace',
        requestedVersion: `replace:${replacement}`,
      };
      dependencies.push(dependency);
    }
    if (replacement.startsWith('.')) dependency.replacementPath = replacement;
  }
  return {
    name: moduleName,
    __architectureEcosystem: 'go',
    __architectureDependencies: dependencies,
  };
}

function parseManifest(manifestPath, contentByPath) {
  if (!contentByPath.has(manifestPath)) {
    return { status: 'missing', data: null, error: 'manifest content was not provided', ecosystem: null };
  }
  try {
    const manifestName = posix.basename(manifestPath);
    const data = manifestName === 'go.mod'
      ? parseGoManifest(contentByPath.get(manifestPath))
      : JSON.parse(contentByPath.get(manifestPath));
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error(`${manifestName} root must be an object`);
    return { status: 'parsed', data, error: null, ecosystem: data.__architectureEcosystem || 'node' };
  } catch (error) {
    return { status: 'invalid', data: null, error: error.message || 'invalid manifest', ecosystem: null };
  }
}

function workspacePatterns(manifest) {
  const raw = manifest?.workspaces;
  const values = Array.isArray(raw) ? raw : Array.isArray(raw?.packages) ? raw.packages : [];
  const patterns = [];
  const seen = new Set();
  let truncated = values.length > MAX_WORKSPACE_PATTERNS;
  for (let index = 0; index < Math.min(values.length, MAX_WORKSPACE_PATTERNS); index += 1) {
    if (typeof values[index] !== 'string') continue;
    const pattern = values[index].trim().replace(/\/$/, '');
    if (!pattern || pattern.length > MAX_WORKSPACE_PATTERN_LENGTH) {
      if (pattern.length > MAX_WORKSPACE_PATTERN_LENGTH) truncated = true;
      continue;
    }
    if (!seen.has(pattern)) {
      seen.add(pattern);
      patterns.push(pattern);
    }
  }
  patterns.sort(compareText);

  const matchers = [];
  let remainingExpansions = MAX_WORKSPACE_EXPANSIONS;
  for (const rawPattern of patterns) {
    if (remainingExpansions <= 0) {
      truncated = true;
      break;
    }
    const negative = rawPattern.startsWith('!');
    const pattern = rawPattern.replace(/^!/, '').replace(/^\.\//, '');
    if (!pattern) continue;
    const expansion = expandBraces(pattern, remainingExpansions);
    remainingExpansions -= expansion.values.length;
    truncated ||= expansion.truncated;
    matchers.push({
      raw: rawPattern,
      negative,
      regexes: expansion.values.map(globRegex),
    });
  }
  return { patterns, matchers, truncated };
}

function expandBraces(pattern, limit) {
  const pending = [pattern];
  const values = [];
  let truncated = false;
  while (pending.length && values.length < limit) {
    const current = pending.pop();
    const match = current.match(/\{([^{}]+)\}/);
    if (!match) {
      values.push(current);
      continue;
    }
    const parts = match[1].split(',');
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      if (pending.length + values.length >= limit) {
        truncated = true;
        break;
      }
      pending.push(`${current.slice(0, match.index)}${parts[index]}${current.slice(match.index + match[0].length)}`);
    }
  }
  if (pending.length) truncated = true;
  return { values: uniqueSorted(values), truncated };
}

function globRegex(pattern) {
  let source = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*';
        index += 1;
      } else {
        source += '[^/]*';
      }
    } else if (character === '?') {
      source += '[^/]';
    } else {
      source += character.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
    }
  }
  return new RegExp(`${source}$`);
}

function matchWorkspaceRoot(relativeRoot, matchers, budget) {
  const matches = (matcher) => {
    for (const regex of matcher.regexes) {
      if (budget.checks >= budget.limit) {
        budget.exceeded = true;
        return false;
      }
      budget.checks += 1;
      if (regex.test(relativeRoot)) return true;
    }
    return false;
  };
  for (const matcher of matchers) {
    if (matcher.negative && matches(matcher)) return null;
    if (budget.exceeded) return null;
  }
  for (const matcher of matchers) {
    if (!matcher.negative && matches(matcher)) return matcher.raw;
    if (budget.exceeded) return null;
  }
  return null;
}

function flattenTargets(value) {
  const targets = [];
  const stack = [{ value, depth: 0 }];
  let visited = 0;
  let truncated = false;
  while (stack.length && targets.length < MAX_MANIFEST_TARGETS && visited < MAX_MANIFEST_TARGET_NODES) {
    const current = stack.pop();
    visited += 1;
    if (current.depth > MAX_MANIFEST_TARGET_DEPTH) {
      truncated = true;
      continue;
    }
    if (typeof current.value === 'string') {
      if (current.value.length <= MAX_MANIFEST_TARGET_LENGTH) targets.push(current.value);
      else truncated = true;
      continue;
    }
    if (Array.isArray(current.value)) {
      const retained = current.value.slice(0, MAX_MANIFEST_TARGET_NODES - visited);
      if (retained.length < current.value.length) truncated = true;
      for (let index = retained.length - 1; index >= 0; index -= 1) {
        stack.push({ value: retained[index], depth: current.depth + 1 });
      }
      continue;
    }
    if (current.value && typeof current.value === 'object') {
      const keys = [];
      for (const key in current.value) {
        if (!Object.hasOwn(current.value, key)) continue;
        if (keys.length >= MAX_MANIFEST_TARGET_NODES - visited) {
          truncated = true;
          break;
        }
        keys.push(key);
      }
      keys.sort(compareText);
      for (let index = keys.length - 1; index >= 0; index -= 1) {
        stack.push({ value: current.value[keys[index]], depth: current.depth + 1 });
      }
    }
  }
  if (stack.length) truncated = true;
  return { targets: uniqueSorted(targets), truncated };
}

function normalizeExports(value, budget) {
  if (value == null) return { items: [], truncated: false };
  const items = [];
  let retainedInManifest = 0;
  let truncated = false;
  const retain = (name, flattened) => {
    truncated ||= flattened.truncated;
    if (!name || name.length > MAX_EXPORT_NAME_LENGTH) {
      budget.manifestExportsExceeded = true;
      budget.droppedExportTargetsLowerBound += Math.max(1, flattened.targets.length);
      truncated = true;
      return;
    }
    const targets = [];
    for (const target of flattened.targets) {
      const itemBytes = byteLength(name) + byteLength(target);
      if (retainedInManifest >= MAX_MANIFEST_TARGETS
        || budget.retainedExportTargets >= budget.manifestExportTargets
        || budget.retainedExportBytes + itemBytes > budget.manifestExportBytes) {
        budget.manifestExportsExceeded = true;
        budget.droppedExportTargetsLowerBound += 1;
        truncated = true;
        continue;
      }
      retainedInManifest += 1;
      budget.retainedExportTargets += 1;
      budget.retainedExportBytes += itemBytes;
      targets.push(target);
    }
    if (targets.length) items.push({ name, targets });
  };

  if (typeof value !== 'object' || Array.isArray(value)) {
    retain('.', flattenTargets(value));
    return { items, truncated };
  }
  const publicKeys = Object.keys(value).filter((key) => key.startsWith('.')).sort(compareText);
  if (!publicKeys.length) {
    retain('.', flattenTargets(value));
    return { items, truncated };
  }
  for (let index = 0; index < publicKeys.length; index += 1) {
    if (retainedInManifest >= MAX_MANIFEST_TARGETS) {
      budget.manifestExportsExceeded = true;
      budget.droppedExportTargetsLowerBound += publicKeys.length - index;
      truncated = true;
      break;
    }
    const name = publicKeys[index];
    retain(name, flattenTargets(value[name]));
  }
  return { items, truncated };
}

function normalizeBins(value, packageName, root, budget) {
  const candidates = typeof value === 'string'
    ? [[packageName || baseName(root), value]]
    : (!value || Array.isArray(value) || typeof value !== 'object')
      ? []
      : Object.keys(value).sort(compareText).map((name) => [name, value[name]]);
  const items = [];
  let truncated = candidates.length > MAX_BINS_PER_MANIFEST;
  for (const [name, binPath] of candidates.slice(0, MAX_BINS_PER_MANIFEST)) {
    if (typeof binPath !== 'string') continue;
    const itemBytes = byteLength(name) + byteLength(binPath);
    if (!name || name.length > MAX_BIN_NAME_LENGTH || binPath.length > MAX_BIN_PATH_LENGTH
      || budget.retainedBins >= budget.manifestBins
      || budget.retainedBinBytes + itemBytes > budget.manifestBinBytes) {
      budget.manifestBinsExceeded = true;
      budget.droppedBins += 1;
      truncated = true;
      continue;
    }
    budget.retainedBins += 1;
    budget.retainedBinBytes += itemBytes;
    items.push({ name, path: binPath });
  }
  if (candidates.length > MAX_BINS_PER_MANIFEST) {
    budget.manifestBinsExceeded = true;
    budget.droppedBins += candidates.length - MAX_BINS_PER_MANIFEST;
  }
  return { items, truncated };
}

function normalizeEntrypoints(manifest, exportsList, bins) {
  const result = [];
  for (const item of exportsList) result.push({ kind: 'export', name: item.name, targets: item.targets });
  for (const item of bins) result.push({ kind: 'bin', name: item.name, targets: [item.path] });
  for (const field of ['main', 'module', 'browser', 'types', 'typings']) {
    if (typeof manifest?.[field] === 'string') result.push({ kind: field, name: field, targets: [manifest[field]] });
  }
  return result.sort((left, right) => compareText(left.kind, right.kind) || compareText(left.name, right.name));
}

function fallbackRoot(filePath) {
  const directory = posix.dirname(filePath);
  if (directory === '.') return '.';
  const parts = directory.split('/');
  if (parts.length > 1 && FALLBACK_CONTAINER_DIRS.has(parts[0])) return `${parts[0]}/${parts[1]}`;
  return parts[0];
}

function makeFallbackModule(root) {
  return {
    id: moduleId(root),
    name: baseName(root),
    packageName: null,
    root,
    kind: 'directory',
    manifestPath: null,
    manifestStatus: 'none',
    private: null,
    workspace: { member: false, ownerId: null, pattern: null, patterns: [] },
    boundary: { strategy: 'directory', confidence: 0.55, evidence: [root] },
    publicApi: { exports: [], bins: [] },
    entrypoints: [],
    manifestDependencies: [],
  };
}

function makeOverflowModule(existingIds) {
  let suffix = 0;
  let id = 'module:__code_atlas_overflow__';
  while (existingIds.has(id)) {
    suffix += 1;
    id = `module:__code_atlas_overflow_${suffix}__`;
  }
  return {
    ...makeFallbackModule('.'),
    id,
    name: '(other modules)',
    overflow: true,
    boundary: {
      strategy: 'resource-limit',
      confidence: 0.2,
      evidence: ['architecture-module-limit'],
    },
  };
}

function makeManifestModule(manifestPath, parsed, manifestBudget) {
  const root = posix.dirname(manifestPath);
  const normalizedRoot = root === '.' ? '.' : root;
  const manifest = parsed.data || {};
  const ecosystem = parsed.ecosystem || (posix.basename(manifestPath) === 'go.mod' ? 'go' : 'node');
  const packageName = typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : null;
  const workspaceConfig = workspacePatterns(manifest);
  const exportsConfig = normalizeExports(manifest.exports, manifestBudget);
  const exportsList = exportsConfig.items;
  const binsConfig = normalizeBins(manifest.bin, packageName, normalizedRoot, manifestBudget);
  const bins = binsConfig.items;
  const manifestDependencies = [];
  for (const [section, type] of DEPENDENCY_SECTIONS) {
    const dependencies = manifest[section];
    if (!dependencies || Array.isArray(dependencies) || typeof dependencies !== 'object') continue;
    for (const dependencyName of Object.keys(dependencies).sort(compareText)) {
      const requestedVersion = dependencies[dependencyName];
      if (typeof requestedVersion !== 'string') continue;
      manifestDependencies.push({ name: dependencyName, type, section, requestedVersion });
    }
  }
  for (const dependency of manifest.__architectureDependencies || []) {
    if (!dependency || typeof dependency.name !== 'string') continue;
    manifestDependencies.push(dependency);
  }
  return {
    id: moduleId(normalizedRoot),
    name: packageName || baseName(normalizedRoot),
    packageName,
    root: normalizedRoot,
    kind: ecosystem === 'go' ? 'go-module' : workspaceConfig.patterns.length ? 'workspace-root' : 'package',
    ecosystem,
    manifestPath,
    manifestStatus: parsed.status,
    private: typeof manifest.private === 'boolean' ? manifest.private : null,
    workspace: { member: false, ownerId: null, pattern: null, patterns: workspaceConfig.patterns },
    workspaceMatchers: workspaceConfig.matchers,
    manifestStructureTruncated: workspaceConfig.truncated || exportsConfig.truncated || binsConfig.truncated,
    boundary: {
      strategy: 'manifest',
      confidence: parsed.status === 'parsed' ? 1 : 0.7,
      evidence: [manifestPath],
    },
    publicApi: { exports: exportsList, bins },
    entrypoints: normalizeEntrypoints(manifest, exportsList, bins),
    manifestDependencies,
  };
}

function moduleOwnershipIndex(modules) {
  return new Map(modules.map((module) => [module.root, module]));
}

function findOwningModule(filePath, ownership) {
  let current = filePath;
  while (current && current !== '.') {
    if (ownership.has(current)) return ownership.get(current);
    const parent = posix.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return ownership.get('.') || null;
}

function workspaceMembership(module, ownerByRoot, budget) {
  if (module.root === '.') return null;
  let ownerRoot = posix.dirname(module.root);
  while (ownerRoot) {
    const owner = ownerByRoot.get(ownerRoot);
    if (owner) {
    const relativeRoot = owner.root === '.' ? module.root : posix.relative(owner.root, module.root);
      if (relativeRoot && !relativeRoot.startsWith('../')) {
        const pattern = matchWorkspaceRoot(relativeRoot, owner.workspaceMatchers || [], budget);
        if (pattern) return { owner, pattern };
        if (budget.exceeded) return null;
      }
    }
    if (ownerRoot === '.') break;
    const parent = posix.dirname(ownerRoot);
    if (parent === ownerRoot) break;
    ownerRoot = parent;
  }
  return null;
}

function edgeKey(from, to) {
  return `${from}\u0000${to}`;
}

function edgeId(from, to) {
  return `module-edge:${encodeURIComponent(from)}:${encodeURIComponent(to)}`;
}

function numericCount(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function sumEvidenceCounts(left, right) {
  return {
    manifest: numericCount(left?.manifest) + numericCount(right?.manifest),
    file: numericCount(left?.file) + numericCount(right?.file),
    workspaceImport: numericCount(left?.workspaceImport) + numericCount(right?.workspaceImport),
  };
}

function stronglyConnectedComponents(moduleIds, outgoingByModule) {
  const visited = new Set();
  const finishOrder = [];

  for (const start of moduleIds) {
    if (visited.has(start)) continue;
    visited.add(start);
    const stack = [{ id: start, nextIndex: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const neighbors = outgoingByModule.get(frame.id) || [];
      if (frame.nextIndex < neighbors.length) {
        const neighbor = neighbors[frame.nextIndex];
        frame.nextIndex += 1;
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          stack.push({ id: neighbor, nextIndex: 0 });
        }
      } else {
        finishOrder.push(frame.id);
        stack.pop();
      }
    }
  }

  const incomingByModule = new Map(moduleIds.map((id) => [id, []]));
  for (const [from, targets] of outgoingByModule) {
    for (const to of targets) incomingByModule.get(to)?.push(from);
  }
  for (const neighbors of incomingByModule.values()) neighbors.sort(compareText);

  const assigned = new Set();
  const components = [];
  for (let index = finishOrder.length - 1; index >= 0; index -= 1) {
    const start = finishOrder[index];
    if (assigned.has(start)) continue;
    assigned.add(start);
    const component = [];
    const stack = [start];
    while (stack.length) {
      const current = stack.pop();
      component.push(current);
      const neighbors = incomingByModule.get(current) || [];
      for (let neighborIndex = neighbors.length - 1; neighborIndex >= 0; neighborIndex -= 1) {
        const neighbor = neighbors[neighborIndex];
        if (assigned.has(neighbor)) continue;
        assigned.add(neighbor);
        stack.push(neighbor);
      }
    }
    components.push(component.sort(compareText));
  }
  return components;
}

/**
 * Describe each module's deterministic position in the directed module graph.
 * Roles are structural facts: entry has no incoming edge, foundation has no
 * outgoing edge, hub connects both directions, leaf is an entry/foundation
 * endpoint with one neighbor, and cycle belongs to a strongly connected
 * component (or a self-loop).
 */
export function analyzeModulePositions(rawModuleIds = [], rawModuleEdges = []) {
  const moduleIds = uniqueSorted(Array.isArray(rawModuleIds) ? rawModuleIds : []);
  const moduleSet = new Set(moduleIds);
  const incomingSets = new Map(moduleIds.map((id) => [id, new Set()]));
  const outgoingSets = new Map(moduleIds.map((id) => [id, new Set()]));
  const incomingEvidence = new Map(moduleIds.map((id) => [id, 0]));
  const outgoingEvidence = new Map(moduleIds.map((id) => [id, 0]));
  const incomingCounts = new Map(moduleIds.map((id) => [id, EMPTY_EVIDENCE_COUNTS]));
  const outgoingCounts = new Map(moduleIds.map((id) => [id, EMPTY_EVIDENCE_COUNTS]));
  const selfLoops = new Set();
  const edges = (Array.isArray(rawModuleEdges) ? rawModuleEdges : [])
    .filter((edge) => edge && moduleSet.has(edge.from) && moduleSet.has(edge.to))
    .sort((left, right) => compareText(left.from, right.from) || compareText(left.to, right.to));

  for (const edge of edges) {
    incomingSets.get(edge.to).add(edge.from);
    outgoingSets.get(edge.from).add(edge.to);
    if (edge.from === edge.to) selfLoops.add(edge.from);
    const evidenceCount = numericCount(edge.evidenceCount);
    incomingEvidence.set(edge.to, incomingEvidence.get(edge.to) + evidenceCount);
    outgoingEvidence.set(edge.from, outgoingEvidence.get(edge.from) + evidenceCount);
    incomingCounts.set(edge.to, sumEvidenceCounts(incomingCounts.get(edge.to), edge.counts));
    outgoingCounts.set(edge.from, sumEvidenceCounts(outgoingCounts.get(edge.from), edge.counts));
  }

  const outgoingByModule = new Map(moduleIds.map((id) => [id, [...outgoingSets.get(id)].sort(compareText)]));
  const cycleByModule = new Map();
  for (const component of stronglyConnectedComponents(moduleIds, outgoingByModule)) {
    const cyclic = component.length > 1 || selfLoops.has(component[0]);
    if (!cyclic) continue;
    for (const id of component) cycleByModule.set(id, component);
  }

  const result = {};
  for (const id of moduleIds) {
    const incomingModuleIds = [...incomingSets.get(id)].sort(compareText);
    const outgoingModuleIds = [...outgoingSets.get(id)].sort(compareText);
    const inDegree = incomingModuleIds.length;
    const outDegree = outgoingModuleIds.length;
    const totalDegree = new Set([...incomingModuleIds, ...outgoingModuleIds]).size;
    let primaryRole = 'hub';
    if (inDegree === 0 && outDegree === 0) primaryRole = 'isolated';
    else if (inDegree === 0) primaryRole = 'entry';
    else if (outDegree === 0) primaryRole = 'foundation';
    const roles = [primaryRole];
    if ((primaryRole === 'entry' || primaryRole === 'foundation') && totalDegree === 1) roles.push('leaf');
    const cycleMembers = cycleByModule.get(id) || [];
    if (cycleMembers.length) roles.push('cycle');

    const incomingEvidenceCounts = incomingCounts.get(id);
    const outgoingEvidenceCounts = outgoingCounts.get(id);
    const totalEvidenceCounts = sumEvidenceCounts(incomingEvidenceCounts, outgoingEvidenceCounts);
    const incomingReferenceEvidenceCount = incomingEvidenceCounts.file + incomingEvidenceCounts.workspaceImport;
    const outgoingReferenceEvidenceCount = outgoingEvidenceCounts.file + outgoingEvidenceCounts.workspaceImport;
    result[id] = {
      primaryRole,
      roles,
      inDegree,
      outDegree,
      totalDegree,
      incomingModuleIds,
      outgoingModuleIds,
      incomingEvidenceCount: incomingEvidence.get(id),
      outgoingEvidenceCount: outgoingEvidence.get(id),
      totalEvidenceCount: incomingEvidence.get(id) + outgoingEvidence.get(id),
      referenceEvidenceCount: {
        incoming: incomingReferenceEvidenceCount,
        outgoing: outgoingReferenceEvidenceCount,
        total: incomingReferenceEvidenceCount + outgoingReferenceEvidenceCount,
      },
      evidenceCounts: {
        incoming: incomingEvidenceCounts,
        outgoing: outgoingEvidenceCounts,
        total: totalEvidenceCounts,
      },
      cycle: {
        member: cycleMembers.length > 0,
        size: cycleMembers.length,
        moduleIds: cycleMembers.slice(0, MAX_CYCLE_MEMBER_SAMPLE),
        ...(cycleMembers.length > MAX_CYCLE_MEMBER_SAMPLE ? { truncated: true } : {}),
      },
    };
  }
  return result;
}

function addEdgeEvidence(edgeMap, from, to, type, confidence, evidence, budget) {
  if (!from || !to || from === to) return;
  const key = edgeKey(from, to);
  if (!edgeMap.has(key)) {
    if (edgeMap.size >= budget.moduleEdges) {
      budget.moduleEdgesExceeded = true;
      budget.droppedEdgeEvidence += 1;
      return;
    }
    edgeMap.set(key, {
      id: edgeId(from, to),
      from,
      to,
      relation: 'depends-on',
      types: new Set(),
      confidence: 0,
      evidence: [],
      evidenceKeys: new Set(),
      evidenceCount: 0,
      counts: { manifest: 0, file: 0, workspaceImport: 0 },
    });
  }
  const edge = edgeMap.get(key);
  edge.types.add(type);
  edge.confidence = Math.max(edge.confidence, confidence);
  const evidenceKey = JSON.stringify(evidence);
  if (edge.evidenceKeys.has(evidenceKey)) return;
  edge.evidenceCount += 1;
  if (edge.evidence.length < MAX_EDGE_EVIDENCE && budget.retainedEdgeEvidence < budget.edgeEvidence) {
    edge.evidence.push(evidence);
    edge.evidenceKeys.add(evidenceKey);
    budget.retainedEdgeEvidence += 1;
  }
  if (evidence.kind === 'manifest-dependency') edge.counts.manifest += 1;
  else if (evidence.kind === 'file-dependency') edge.counts.file += 1;
  else if (evidence.kind === 'workspace-import') edge.counts.workspaceImport += 1;
}

function externalEntry(map, moduleIdValue, dependencyName, budget) {
  const key = `${moduleIdValue}\u0000${dependencyName}`;
  if (!map.has(key)) {
    if (map.size >= budget.externalDependencies) {
      budget.externalDependenciesExceeded = true;
      budget.droppedExternalEvidence += 1;
      return null;
    }
    map.set(key, {
      moduleId: moduleIdValue,
      name: dependencyName,
      declaredTypes: new Set(),
      manifestEvidenceCount: 0,
      importEvidenceCount: 0,
      sampleFiles: new Set(),
    });
  }
  return map.get(key);
}

function packageForSpecifier(specifier, packageModules) {
  let candidate = String(specifier || '');
  while (candidate) {
    if (packageModules.has(candidate)) return packageModules.get(candidate);
    const separator = candidate.lastIndexOf('/');
    if (separator < 0) break;
    candidate = candidate.slice(0, separator);
  }
  return null;
}

function localReplacementRoot(moduleRoot, replacementPath) {
  if (typeof replacementPath !== 'string' || !replacementPath.startsWith('.')) return null;
  const joined = posix.normalize(posix.join(moduleRoot === '.' ? '' : moduleRoot, replacementPath));
  if (joined === '.') return '.';
  return normalizePath(joined) || null;
}

function countEntries(record = {}) {
  return Object.values(record || {}).reduce((sum, values) => sum + (Array.isArray(values) ? values.length : 0), 0);
}

function normalizedArrayRecord(record = {}, { pathValues = false } = {}) {
  const result = new Map();
  for (const [rawPath, rawValues] of Object.entries(record || {})) {
    const filePath = normalizePath(rawPath);
    if (!filePath || !Array.isArray(rawValues)) continue;
    if (!result.has(filePath)) result.set(filePath, []);
    result.get(filePath).push(...rawValues);
  }
  const entries = [...result.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([filePath, values]) => {
      const normalizedValues = values.map((value) => (
        typeof value === 'string' ? (pathValues ? normalizePath(value) : value.trim()) : ''
      ));
      return [filePath, uniqueSorted(normalizedValues)];
    });
  return Object.fromEntries(entries);
}

function buildModuleAggregates(
  modules,
  fileAssignments,
  sourceSet,
  relationScannedSourceSet,
  analyzedSourceSet,
  internalEdges,
  edgeList,
  externalList,
  unresolvedImports,
) {
  const aggregates = new Map(modules.map((module) => [module.id, {
    files: [],
    sourceFileCount: 0,
    relationScannedSourceFileCount: 0,
    analyzedSourceFileCount: 0,
    incomingModuleCount: 0,
    outgoingModuleCount: 0,
    incomingEvidenceCount: 0,
    outgoingEvidenceCount: 0,
    unresolvedImportCount: 0,
    externalDependencies: [],
  }]));
  for (const assignment of fileAssignments) {
    const aggregate = aggregates.get(assignment.moduleId);
    if (!aggregate) continue;
    aggregate.files.push(assignment.path);
    if (sourceSet.has(assignment.path)) aggregate.sourceFileCount += 1;
    if (relationScannedSourceSet.has(assignment.path)) aggregate.relationScannedSourceFileCount += 1;
    if (analyzedSourceSet.has(assignment.path)) aggregate.analyzedSourceFileCount += 1;
    aggregate.unresolvedImportCount += unresolvedImports[assignment.path]?.length || 0;
  }
  for (const edge of edgeList) {
    const outgoing = aggregates.get(edge.from);
    const incoming = aggregates.get(edge.to);
    if (outgoing) {
      outgoing.outgoingModuleCount += 1;
      outgoing.outgoingEvidenceCount += edge.evidenceCount;
    }
    if (incoming) {
      incoming.incomingModuleCount += 1;
      incoming.incomingEvidenceCount += edge.evidenceCount;
    }
  }
  for (const entry of externalList) {
    const aggregate = aggregates.get(entry.moduleId);
    if (!aggregate) continue;
    aggregate.externalDependencies.push({
      name: entry.name,
      declaredTypes: [...entry.declaredTypes].sort(compareText),
      manifestEvidenceCount: entry.manifestEvidenceCount,
      importEvidenceCount: entry.importEvidenceCount,
      sampleFiles: [...entry.sampleFiles].sort(compareText).slice(0, MAX_EDGE_EVIDENCE),
    });
  }
  for (const aggregate of aggregates.values()) {
    aggregate.files.sort(compareText);
    aggregate.externalDependencies.sort((left, right) => compareText(left.name, right.name));
  }
  return aggregates;
}

function finalModule(module, aggregate, internalEdges, position) {
  const moduleFiles = aggregate.files;
  return {
    id: module.id,
    name: module.name,
    packageName: module.packageName,
    root: module.root,
    kind: module.kind,
    ecosystem: module.ecosystem || null,
    manifestPath: module.manifestPath,
    manifestStatus: module.manifestStatus,
    private: module.private,
    workspace: module.workspace,
    boundary: module.boundary,
    publicApi: module.publicApi,
    entrypoints: module.entrypoints,
    ...(module.overflow ? { overflow: true } : {}),
    position,
    files: moduleFiles,
    externalDependencies: aggregate.externalDependencies,
    stats: {
      fileCount: moduleFiles.length,
      sourceFileCount: aggregate.sourceFileCount,
      relationScannedSourceFileCount: aggregate.relationScannedSourceFileCount,
      analyzedSourceFileCount: aggregate.analyzedSourceFileCount,
      internalFileEdgeCount: internalEdges.get(module.id) || 0,
      incomingModuleCount: aggregate.incomingModuleCount,
      outgoingModuleCount: aggregate.outgoingModuleCount,
      incomingEvidenceCount: aggregate.incomingEvidenceCount,
      outgoingEvidenceCount: aggregate.outgoingEvidenceCount,
      unresolvedImportCount: aggregate.unresolvedImportCount,
    },
  };
}

/**
 * Build a deterministic, serializable architecture index from a repository tree,
 * available text content, and the existing file dependency graph.
 */
export function buildArchitectureIndex(allFiles = [], codeFiles = [], dependencyGraph = {}, options = {}) {
  const resourceLimit = (name) => {
    const configured = Number(options.resourceLimits?.[name]);
    const hardLimit = ARCHITECTURE_RESOURCE_LIMITS[name];
    return Number.isSafeInteger(configured) && configured > 0
      ? Math.min(configured, hardLimit)
      : hardLimit;
  };
  const limits = {
    files: resourceLimit('files'),
    filePathBytes: resourceLimit('filePathBytes'),
    modules: resourceLimit('modules'),
    moduleEdges: resourceLimit('moduleEdges'),
    externalDependencies: resourceLimit('externalDependencies'),
    edgeEvidence: resourceLimit('edgeEvidence'),
    workspaceMatchChecks: resourceLimit('workspaceMatchChecks'),
    manifestBins: resourceLimit('manifestBins'),
    manifestBinBytes: resourceLimit('manifestBinBytes'),
    manifestExportTargets: resourceLimit('manifestExportTargets'),
    manifestExportBytes: resourceLimit('manifestExportBytes'),
  };
  const normalizedCodeFiles = (Array.isArray(codeFiles) ? codeFiles : [])
    .filter((file) => file && typeof file.content === 'string')
    .map((file) => ({ path: normalizePath(file.path), content: file.content }))
    .filter((file) => file.path)
    .sort((left, right) => compareText(left.path, right.path) || compareText(left.content, right.content));
  const contentByPath = new Map();
  for (const file of normalizedCodeFiles) if (!contentByPath.has(file.path)) contentByPath.set(file.path, file.content);
  const inputFiles = Array.isArray(allFiles) && allFiles.length ? allFiles : normalizedCodeFiles.map((file) => file.path);
  const detectedFiles = uniqueSorted(inputFiles.map(normalizePath));
  const detectedFileSet = new Set(detectedFiles);
  const detectedPackageManifestPaths = detectedFiles.filter((filePath) => posix.basename(filePath) === 'package.json');
  const packageManifestRoots = new Set(detectedPackageManifestPaths.map((filePath) => posix.dirname(filePath)));
  const detectedGoManifestPaths = detectedFiles.filter((filePath) => posix.basename(filePath) === 'go.mod');
  const conflictingGoManifestPaths = detectedGoManifestPaths
    .filter((filePath) => packageManifestRoots.has(posix.dirname(filePath)));
  const detectedManifestPaths = uniqueSorted([
    ...detectedPackageManifestPaths,
    ...detectedGoManifestPaths.filter((filePath) => !packageManifestRoots.has(posix.dirname(filePath))),
  ]);
  const unsupportedModuleManifestPaths = uniqueSorted([
    ...detectedFiles.filter(isUnsupportedModuleManifest),
    ...conflictingGoManifestPaths,
  ]);
  const prioritySourcePaths = uniqueSorted((dependencyGraph?.files || []).map(normalizePath))
    .filter((filePath) => detectedFileSet.has(filePath));
  const supportedManifestPathSet = new Set(detectedManifestPaths);
  const manifestPathSet = new Set(detectedManifestPaths);
  const prioritySet = new Set([...detectedManifestPaths, ...prioritySourcePaths]);
  const orderedFileCandidates = [
    // Module boundaries are the architecture index's primary evidence. Preserve
    // manifests before source paths when a hostile/huge tree reaches a budget.
    ...detectedManifestPaths,
    ...prioritySourcePaths.filter((filePath) => !manifestPathSet.has(filePath)),
    ...detectedFiles.filter((filePath) => !prioritySet.has(filePath)),
  ];
  const selectedFiles = [];
  let selectedFilePathBytes = 0;
  let fileLimitExceeded = false;
  for (const filePath of orderedFileCandidates) {
    const pathBytes = byteLength(filePath);
    if (selectedFiles.length >= limits.files || selectedFilePathBytes + pathBytes > limits.filePathBytes) {
      fileLimitExceeded = true;
      continue;
    }
    selectedFiles.push(filePath);
    selectedFilePathBytes += pathBytes;
  }
  const files = selectedFiles.sort(compareText);
  const manifestPaths = files.filter((filePath) => supportedManifestPathSet.has(filePath));
  const retainedManifestPaths = manifestPaths.slice(0, limits.modules);
  const retainedManifestSet = new Set(retainedManifestPaths);
  const skippedManifestPaths = detectedManifestPaths.filter((manifestPath) => !retainedManifestSet.has(manifestPath));
  const manifestParse = new Map(retainedManifestPaths.map((manifestPath) => [manifestPath, parseManifest(manifestPath, contentByPath)]));
  const manifestBudget = {
    manifestBins: limits.manifestBins,
    manifestBinBytes: limits.manifestBinBytes,
    retainedBins: 0,
    retainedBinBytes: 0,
    droppedBins: 0,
    manifestBinsExceeded: false,
    manifestExportTargets: limits.manifestExportTargets,
    manifestExportBytes: limits.manifestExportBytes,
    retainedExportTargets: 0,
    retainedExportBytes: 0,
    droppedExportTargetsLowerBound: 0,
    manifestExportsExceeded: false,
  };
  let modules = retainedManifestPaths
    .map((manifestPath) => makeManifestModule(manifestPath, manifestParse.get(manifestPath), manifestBudget))
    .sort((left, right) => rootDepth(left.root) - rootDepth(right.root) || compareText(left.root, right.root));
  const detectedManifestModuleCount = detectedManifestPaths.length;
  const selectedManifestModuleCount = modules.length;
  let moduleLimitExceeded = detectedManifestPaths.length > limits.modules;
  const manifestStructureTruncatedCount = modules.filter((module) => module.manifestStructureTruncated).length;

  let ownership = moduleOwnershipIndex(modules);
  let uncoveredFiles = files.filter((filePath) => !findOwningModule(filePath, ownership));
  const detectedFallbackRoots = uniqueSorted(uncoveredFiles.map(fallbackRoot));
  let availableModuleSlots = Math.max(0, limits.modules - modules.length);
  if (detectedFallbackRoots.length > availableModuleSlots) {
    moduleLimitExceeded = true;
    if (availableModuleSlots === 0 && !modules.some((module) => module.root === '.') && modules.length) {
      modules.pop();
      availableModuleSlots = 1;
    }
    const detailedFallbackCount = Math.max(0, availableModuleSlots - 1);
    for (const root of detectedFallbackRoots.slice(0, detailedFallbackCount)) modules.push(makeFallbackModule(root));
    if (modules.length < limits.modules && !modules.some((module) => module.root === '.')) {
      modules.push(makeOverflowModule(new Set(modules.map((module) => module.id))));
    }
  } else {
    for (const root of detectedFallbackRoots) modules.push(makeFallbackModule(root));
  }
  if (!modules.length && files.length) modules.push(makeFallbackModule('.'));

  const workspaceOwnerByRoot = new Map(modules
    .filter((module) => !module.overflow && module.workspace.patterns.length)
    .map((module) => [module.root, module]));
  const workspaceMatchBudget = {
    limit: limits.workspaceMatchChecks,
    checks: 0,
    exceeded: false,
  };
  for (const module of modules) {
    if (module.overflow) continue;
    const membership = workspaceMembership(module, workspaceOwnerByRoot, workspaceMatchBudget);
    if (!membership) continue;
    module.workspace.member = true;
    module.workspace.ownerId = membership.owner.id;
    module.workspace.pattern = membership.pattern;
    if (!module.workspace.patterns.length && module.ecosystem !== 'go') module.kind = 'workspace-package';
    module.boundary.evidence.push(`${membership.owner.manifestPath}#workspaces:${membership.pattern}`);
  }

  modules.sort((left, right) => rootDepth(left.root) - rootDepth(right.root) || compareText(left.root, right.root));
  ownership = moduleOwnershipIndex(modules);
  uncoveredFiles = files.filter((filePath) => !findOwningModule(filePath, ownership));
  const fileAssignments = files.map((filePath) => ({ path: filePath, moduleId: findOwningModule(filePath, ownership)?.id || null }));
  const fileToModule = Object.fromEntries(fileAssignments.map((item) => [item.path, item.moduleId]));

  const packageGroups = new Map();
  for (const module of modules) {
    if (!module.packageName) continue;
    if (!packageGroups.has(module.packageName)) packageGroups.set(module.packageName, []);
    packageGroups.get(module.packageName).push(module);
  }
  const packageModules = new Map([...packageGroups.entries()]
    .filter(([, matches]) => matches.length === 1)
    .map(([packageName, matches]) => [packageName, matches[0]]));
  const duplicatePackageNames = [...packageGroups.entries()]
    .filter(([, matches]) => matches.length > 1)
    .map(([name, matches]) => ({ name, moduleIds: matches.map((module) => module.id).sort(compareText) }))
    .sort((left, right) => compareText(left.name, right.name));
  const moduleByRoot = new Map(modules.map((module) => [module.root, module]));
  const replacementTargetsByModule = new Map();
  for (const module of modules) {
    const replacements = new Map();
    for (const dependency of module.manifestDependencies) {
      const targetRoot = localReplacementRoot(module.root, dependency.replacementPath);
      const target = targetRoot ? moduleByRoot.get(targetRoot) : null;
      if (target && target.id !== module.id) replacements.set(dependency.name, target);
    }
    replacementTargetsByModule.set(module.id, replacements);
  }

  const edgeMap = new Map();
  const externalMap = new Map();
  const resourceBudget = {
    ...limits,
    moduleEdgesExceeded: false,
    externalDependenciesExceeded: false,
    retainedEdgeEvidence: 0,
    droppedEdgeEvidence: 0,
    droppedExternalEvidence: 0,
  };
  let unresolvedWorkspaceDependencyCount = 0;
  const unresolvedWorkspaceDependencies = [];
  for (const module of modules) {
    for (const declared of module.manifestDependencies) {
      const replacementRoot = localReplacementRoot(module.root, declared.replacementPath);
      const target = (replacementRoot ? moduleByRoot.get(replacementRoot) : null)
        || packageModules.get(declared.name)
        || null;
      if (target && target.id !== module.id) {
        addEdgeEvidence(edgeMap, module.id, target.id, declared.type, 1, {
          kind: 'manifest-dependency',
          manifestPath: module.manifestPath,
          dependencyName: declared.name,
          section: declared.section,
          requestedVersion: declared.requestedVersion,
          ...(declared.replacementPath ? { replacementPath: declared.replacementPath } : {}),
        }, resourceBudget);
      } else if (!target) {
        if (declared.replacementPath || /^(?:workspace|file|link):/i.test(declared.requestedVersion || '')) {
          unresolvedWorkspaceDependencyCount += 1;
          if (unresolvedWorkspaceDependencies.length < MAX_DIAGNOSTIC_SAMPLE) {
            unresolvedWorkspaceDependencies.push({
              moduleId: module.id,
              manifestPath: module.manifestPath,
              dependencyName: declared.name,
              requestedVersion: declared.requestedVersion,
              ...(declared.replacementPath ? { replacementPath: declared.replacementPath } : {}),
            });
          }
        }
        const entry = externalEntry(externalMap, module.id, declared.name, resourceBudget);
        if (!entry) continue;
        entry.declaredTypes.add(declared.type);
        entry.manifestEvidenceCount += 1;
      }
    }
  }

  const graphDependencies = normalizedArrayRecord(dependencyGraph?.dependencies, { pathValues: true });
  const internalEdges = new Map();
  let fileEdgeCount = 0;
  let assignedFileEdgeCount = 0;
  for (const fromFile of Object.keys(graphDependencies).map(normalizePath).filter(Boolean).sort(compareText)) {
    const fromModule = fileToModule[fromFile];
    const targets = uniqueSorted((graphDependencies[fromFile] || []).map(normalizePath));
    for (const toFile of targets) {
      fileEdgeCount += 1;
      const toModule = fileToModule[toFile];
      if (!fromModule || !toModule) continue;
      assignedFileEdgeCount += 1;
      if (fromModule === toModule) {
        internalEdges.set(fromModule, (internalEdges.get(fromModule) || 0) + 1);
      } else {
        addEdgeEvidence(edgeMap, fromModule, toModule, 'file-import', 0.95, {
          kind: 'file-dependency', fromFile, toFile,
        }, resourceBudget);
      }
    }
  }

  const graphExternal = normalizedArrayRecord(dependencyGraph?.externalDependencies);
  for (const fromFile of Object.keys(graphExternal).map(normalizePath).filter(Boolean).sort(compareText)) {
    const fromModule = fileToModule[fromFile];
    if (!fromModule) continue;
    const localReplacements = replacementTargetsByModule.get(fromModule);
    for (const specifier of uniqueSorted(graphExternal[fromFile] || [])) {
      const target = (localReplacements ? packageForSpecifier(specifier, localReplacements) : null)
        || packageForSpecifier(specifier, packageModules);
      if (target && target.id !== fromModule) {
        addEdgeEvidence(edgeMap, fromModule, target.id, 'workspace-import', 0.9, {
          kind: 'workspace-import', fromFile, specifier, packageName: target.packageName,
        }, resourceBudget);
      } else if (!target) {
        const entry = externalEntry(externalMap, fromModule, specifier, resourceBudget);
        if (!entry) continue;
        entry.importEvidenceCount += 1;
        if (entry.sampleFiles.size < MAX_EDGE_EVIDENCE) entry.sampleFiles.add(fromFile);
      }
    }
  }

  const moduleEdges = [...edgeMap.values()]
    .sort((left, right) => compareText(left.from, right.from) || compareText(left.to, right.to))
    .map((edge) => {
      return {
        id: edge.id,
        from: edge.from,
        to: edge.to,
        relation: edge.relation,
        types: [...edge.types].sort(compareText),
        weight: edge.evidenceCount,
        confidence: edge.confidence,
        evidenceCount: edge.evidenceCount,
        evidenceTruncated: edge.evidenceCount > edge.evidence.length,
        evidence: edge.evidence,
        counts: edge.counts,
      };
    });

  const graphFiles = uniqueSorted((dependencyGraph?.files || files.filter(isDependencySource)).map(normalizePath));
  const sourceSet = new Set(graphFiles);
  const analyzedSourceSet = new Set(graphFiles.filter((filePath) => contentByPath.has(filePath)));
  const relationScanInput = Array.isArray(options.relationScannedFiles)
    ? options.relationScannedFiles
    : null;
  // Legacy callers only supplied the files whose content was available. Treat those
  // files as both relationship-scanned and deeply read rather than claiming coverage
  // that the old payload cannot prove.
  const relationScannedSourceSet = new Set((relationScanInput || [...analyzedSourceSet])
    .map(normalizePath)
    .filter((filePath) => sourceSet.has(filePath)));
  const externalList = [...externalMap.values()].sort((left, right) => compareText(left.moduleId, right.moduleId) || compareText(left.name, right.name));
  const unresolvedImports = normalizedArrayRecord(dependencyGraph?.unresolvedImports);
  const modulePositions = analyzeModulePositions(modules.map((module) => module.id), moduleEdges);
  const moduleAggregates = buildModuleAggregates(
    modules,
    fileAssignments,
    sourceSet,
    relationScannedSourceSet,
    analyzedSourceSet,
    internalEdges,
    moduleEdges,
    externalList,
    unresolvedImports,
  );
  const finalModules = modules.map((module) => finalModule(
    module,
    moduleAggregates.get(module.id),
    internalEdges,
    modulePositions[module.id],
  ));

  const parsedManifestCount = [...manifestParse.values()].filter((item) => item.status === 'parsed').length;
  const invalidManifests = retainedManifestPaths.filter((manifestPath) => manifestParse.get(manifestPath).status === 'invalid');
  const missingManifestContents = retainedManifestPaths.filter((manifestPath) => manifestParse.get(manifestPath).status === 'missing');
  const missingRelationFiles = graphFiles.filter((filePath) => !relationScannedSourceSet.has(filePath));
  const missingDeepReadFiles = graphFiles.filter((filePath) => !analyzedSourceSet.has(filePath));
  const assignedFiles = fileAssignments.filter((item) => item.moduleId).length;
  const resourceTruncated = fileLimitExceeded
    || moduleLimitExceeded
    || manifestStructureTruncatedCount > 0
    || workspaceMatchBudget.exceeded
    || resourceBudget.moduleEdgesExceeded
    || resourceBudget.externalDependenciesExceeded
    || uncoveredFiles.length > 0;
  const relationGraphTruncated = Boolean(options.relationScanTruncated)
    || Boolean(dependencyGraph?.stats?.truncated)
    || Boolean(dependencyGraph?.coverage?.truncated)
    || Boolean(options.truncated)
    || relationScannedSourceSet.size < graphFiles.length
    || duplicatePackageNames.length > 0
    || unsupportedModuleManifestPaths.length > 0
    || resourceTruncated;
  const deepReadTruncated = Boolean(options.deepReadTruncated)
    || analyzedSourceSet.size < graphFiles.length;
  const analyzedBytes = normalizedCodeFiles.reduce((sum, file) => sum + byteLength(file.content), 0);
  const workspacePackageCount = finalModules.filter((module) => module.workspace.member).length;
  const externalImportCount = countEntries(graphExternal);
  const unresolvedImportCount = countEntries(unresolvedImports);
  const largeProjectReasons = [];
  const metric = (code, value, threshold) => { if (value >= threshold) largeProjectReasons.push({ code, value, threshold }); };
  metric('file-count', detectedFiles.length, LARGE_PROJECT_THRESHOLDS.fileCount);
  metric('source-file-count', graphFiles.length, LARGE_PROJECT_THRESHOLDS.sourceFileCount);
  metric('module-count', finalModules.length, LARGE_PROJECT_THRESHOLDS.moduleCount);
  metric('analyzed-bytes', analyzedBytes, LARGE_PROJECT_THRESHOLDS.analyzedBytes);
  metric('file-edge-count', fileEdgeCount, LARGE_PROJECT_THRESHOLDS.fileEdgeCount);
  // Incomplete dependency evidence is not, by itself, a signal that the
  // project is large. A small repository can be incomplete because a manifest
  // is invalid/unsupported or a file fetch failed. Only resource exhaustion
  // should make truncation influence the automatic mode recommendation.
  if (resourceTruncated) largeProjectReasons.push({ code: 'truncated-analysis', value: true, threshold: false });

  const relationCoverage = {
    scanned: relationScannedSourceSet.size,
    total: graphFiles.length,
    ratio: ratio(relationScannedSourceSet.size, graphFiles.length),
    truncated: relationGraphTruncated,
    missingSample: missingRelationFiles.slice(0, MAX_COVERAGE_SAMPLE),
  };
  const deepReadCoverage = {
    analyzed: analyzedSourceSet.size,
    total: graphFiles.length,
    ratio: ratio(analyzedSourceSet.size, graphFiles.length),
    truncated: deepReadTruncated,
    missingSample: missingDeepReadFiles.slice(0, MAX_COVERAGE_SAMPLE),
  };
  const manifestCoverage = {
    parsed: parsedManifestCount,
    total: detectedManifestPaths.length,
    ratio: ratio(parsedManifestCount, detectedManifestPaths.length),
    invalid: invalidManifests.length,
    missingContent: missingManifestContents.length,
    skippedByResourceLimit: skippedManifestPaths.length,
  };
  const assignmentCoverage = {
    assigned: assignedFiles,
    total: detectedFiles.length,
    ratio: ratio(assignedFiles, detectedFiles.length),
  };
  const dependencyCoverage = {
    assigned: assignedFileEdgeCount,
    resolved: fileEdgeCount,
    unresolved: unresolvedImportCount + unresolvedWorkspaceDependencyCount,
    unresolvedImports: unresolvedImportCount,
    unresolvedWorkspaceDependencies: unresolvedWorkspaceDependencyCount,
    total: fileEdgeCount + unresolvedImportCount + unresolvedWorkspaceDependencyCount,
    ratio: ratio(
      assignedFileEdgeCount,
      fileEdgeCount + unresolvedImportCount + unresolvedWorkspaceDependencyCount,
    ),
  };

  return {
    schemaVersion: ARCHITECTURE_SCHEMA_VERSION,
    resolverVersion: ARCHITECTURE_RESOLVER_VERSION,
    sourceRevision: options.sourceRevision || null,
    mode: 'architecture',
    profile: {
      fileCount: detectedFiles.length,
      selectedFileCount: files.length,
      selectedFilePathBytes,
      fileInventoryTruncated: fileLimitExceeded,
      sourceFileCount: graphFiles.length,
      relationScannedSourceFileCount: relationScannedSourceSet.size,
      analyzedSourceFileCount: analyzedSourceSet.size,
      analyzedBytes,
      maxPathDepth: detectedFiles.reduce((maximum, filePath) => Math.max(maximum, filePath.split('/').length), 0),
      manifestCount: detectedManifestPaths.length,
      selectedManifestCount: manifestPaths.length,
      detectedManifestModuleCount,
      selectedManifestModuleCount,
      detectedFallbackModuleCount: detectedFallbackRoots.length,
      packageCount: finalModules.filter((module) => module.manifestPath).length,
      workspacePackageCount,
      moduleCount: finalModules.length,
      fileEdgeCount,
      moduleEdgeCount: moduleEdges.length,
      externalImportCount,
      unresolvedImportCount,
      unresolvedWorkspaceDependencyCount,
      duplicatePackageNameCount: duplicatePackageNames.length,
      unsupportedModuleManifestCount: unsupportedModuleManifestPaths.length,
      truncated: relationGraphTruncated,
      resourceTruncated,
      largeProject: largeProjectReasons.length > 0,
      recommendedMode: largeProjectReasons.length ? 'architecture' : 'standard',
      largeProjectReasons,
    },
    coverage: {
      complete: relationCoverage.ratio === 1
        && manifestCoverage.ratio === 1
        && assignmentCoverage.ratio === 1
        && dependencyCoverage.ratio === 1
        && !relationGraphTruncated,
      relations: relationCoverage,
      deepRead: deepReadCoverage,
      // Backward compatibility: `source` historically represented expensive source
      // reading coverage. New clients should use `deepRead` explicitly.
      source: deepReadCoverage,
      manifests: manifestCoverage,
      assignments: assignmentCoverage,
      dependencies: dependencyCoverage,
    },
    modules: finalModules,
    moduleEdges,
    fileToModule,
    diagnostics: {
      invalidManifests: invalidManifests.slice(0, MAX_DIAGNOSTIC_SAMPLE).map((manifestPath) => ({
        path: manifestPath,
        error: manifestParse.get(manifestPath).error,
      })),
      missingManifestContents: missingManifestContents.slice(0, MAX_DIAGNOSTIC_SAMPLE),
      skippedManifestPaths: skippedManifestPaths.slice(0, MAX_DIAGNOSTIC_SAMPLE),
      manifestDiagnosticsTruncated: invalidManifests.length > MAX_DIAGNOSTIC_SAMPLE
        || missingManifestContents.length > MAX_DIAGNOSTIC_SAMPLE
        || skippedManifestPaths.length > MAX_DIAGNOSTIC_SAMPLE,
      invalidManifestCount: invalidManifests.length,
      missingManifestContentCount: missingManifestContents.length,
      skippedManifestCount: skippedManifestPaths.length,
      resourceLimits: {
        limits,
        fileLimitExceeded,
        detectedFileCount: detectedFiles.length,
        selectedFileCount: files.length,
        selectedFilePathBytes,
        omittedFileCount: detectedFiles.length - files.length,
        detectedManifestCount: detectedManifestPaths.length,
        selectedManifestCount: manifestPaths.length,
        processedManifestCount: retainedManifestPaths.length,
        manifestStructureTruncatedCount,
        workspaceMatchChecks: workspaceMatchBudget.checks,
        workspaceMatchChecksExceeded: workspaceMatchBudget.exceeded,
        retainedManifestBins: manifestBudget.retainedBins,
        retainedManifestBinBytes: manifestBudget.retainedBinBytes,
        droppedManifestBins: manifestBudget.droppedBins,
        manifestBinsExceeded: manifestBudget.manifestBinsExceeded,
        retainedManifestExportTargets: manifestBudget.retainedExportTargets,
        retainedManifestExportBytes: manifestBudget.retainedExportBytes,
        droppedManifestExportTargetsLowerBound: manifestBudget.droppedExportTargetsLowerBound,
        manifestExportsExceeded: manifestBudget.manifestExportsExceeded,
        moduleLimitExceeded,
        moduleEdgesExceeded: resourceBudget.moduleEdgesExceeded,
        externalDependenciesExceeded: resourceBudget.externalDependenciesExceeded,
        retainedEdgeEvidence: resourceBudget.retainedEdgeEvidence,
        droppedEdgeEvidence: resourceBudget.droppedEdgeEvidence,
        droppedExternalEvidence: resourceBudget.droppedExternalEvidence,
        unassignedFileCount: uncoveredFiles.length,
      },
      duplicatePackageNames,
      unsupportedModuleManifests: unsupportedModuleManifestPaths.slice(0, MAX_DIAGNOSTIC_SAMPLE),
      unsupportedModuleManifestCount: unsupportedModuleManifestPaths.length,
      unresolvedWorkspaceDependencies,
      unresolvedWorkspaceDependencyCount,
      dependencyResolver: dependencyGraph?.stats?.resolverDiagnostics || null,
    },
  };
}
