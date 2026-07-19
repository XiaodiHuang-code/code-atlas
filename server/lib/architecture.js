import path from 'path';
import { isDependencySource } from './dependencyGraph.js';

export const ARCHITECTURE_SCHEMA_VERSION = 1;
export const ARCHITECTURE_RESOLVER_VERSION = 'js-workspaces-v1';

const posix = path.posix;
const LARGE_PROJECT_THRESHOLDS = Object.freeze({
  fileCount: 2000,
  sourceFileCount: 800,
  moduleCount: 8,
  analyzedBytes: 10 * 1024 * 1024,
  fileEdgeCount: 3000,
});
const DEPENDENCY_SECTIONS = Object.freeze([
  ['dependencies', 'runtime'],
  ['optionalDependencies', 'optional'],
  ['peerDependencies', 'peer'],
  ['devDependencies', 'development'],
]);
const FALLBACK_CONTAINER_DIRS = new Set([
  'app', 'apps', 'client', 'crates', 'lib', 'libs', 'modules', 'packages', 'plugins',
  'server', 'services', 'src', 'test', 'tests', 'tools',
]);
const MAX_EDGE_EVIDENCE = 24;
const MAX_COVERAGE_SAMPLE = 24;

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

function isWithinRoot(filePath, root) {
  return root === '.' || filePath === root || filePath.startsWith(`${root}/`);
}

function baseName(root) {
  return root === '.' ? '(root)' : posix.basename(root);
}

function parseManifest(manifestPath, contentByPath) {
  if (!contentByPath.has(manifestPath)) {
    return { status: 'missing', data: null, error: 'manifest content was not provided' };
  }
  try {
    const data = JSON.parse(contentByPath.get(manifestPath));
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('package.json root must be an object');
    return { status: 'parsed', data, error: null };
  } catch (error) {
    return { status: 'invalid', data: null, error: error.message || 'invalid JSON' };
  }
}

function workspacePatterns(manifest) {
  const raw = manifest?.workspaces;
  const values = Array.isArray(raw) ? raw : Array.isArray(raw?.packages) ? raw.packages : [];
  return uniqueSorted(values.filter((value) => typeof value === 'string').map((value) => value.trim().replace(/\/$/, '')));
}

function expandBraces(pattern) {
  const match = pattern.match(/\{([^{}]+)\}/);
  if (!match) return [pattern];
  return match[1].split(',').flatMap((part) => expandBraces(`${pattern.slice(0, match.index)}${part}${pattern.slice(match.index + match[0].length)}`));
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

function matchWorkspaceRoot(relativeRoot, patterns) {
  const matches = (rawPattern) => {
    const pattern = rawPattern.replace(/^!/, '').replace(/^\.\//, '');
    return Boolean(pattern) && expandBraces(pattern).some((expanded) => globRegex(expanded).test(relativeRoot));
  };
  if (patterns.some((pattern) => pattern.startsWith('!') && matches(pattern))) return null;
  return patterns.find((pattern) => !pattern.startsWith('!') && matches(pattern)) || null;
}

function flattenTargets(value, result = []) {
  if (typeof value === 'string') result.push(value);
  else if (Array.isArray(value)) value.forEach((item) => flattenTargets(item, result));
  else if (value && typeof value === 'object') {
    Object.keys(value).sort(compareText).forEach((key) => flattenTargets(value[key], result));
  }
  return result;
}

function normalizeExports(value) {
  if (value == null) return [];
  if (typeof value !== 'object' || Array.isArray(value)) {
    return [{ name: '.', targets: uniqueSorted(flattenTargets(value)) }].filter((item) => item.targets.length);
  }
  const keys = Object.keys(value);
  const publicKeys = keys.filter((key) => key.startsWith('.')).sort(compareText);
  if (!publicKeys.length) {
    const targets = uniqueSorted(flattenTargets(value));
    return targets.length ? [{ name: '.', targets }] : [];
  }
  return publicKeys
    .map((name) => ({ name, targets: uniqueSorted(flattenTargets(value[name])) }))
    .filter((item) => item.targets.length);
}

function normalizeBins(value, packageName, root) {
  if (typeof value === 'string') {
    return [{ name: packageName || baseName(root), path: value }];
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') return [];
  return Object.keys(value)
    .sort(compareText)
    .filter((name) => typeof value[name] === 'string')
    .map((name) => ({ name, path: value[name] }));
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

function makeManifestModule(manifestPath, parsed) {
  const root = posix.dirname(manifestPath);
  const normalizedRoot = root === '.' ? '.' : root;
  const manifest = parsed.data || {};
  const packageName = typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : null;
  const patterns = workspacePatterns(manifest);
  const exportsList = normalizeExports(manifest.exports);
  const bins = normalizeBins(manifest.bin, packageName, normalizedRoot);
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
  return {
    id: moduleId(normalizedRoot),
    name: packageName || baseName(normalizedRoot),
    packageName,
    root: normalizedRoot,
    kind: patterns.length ? 'workspace-root' : 'package',
    manifestPath,
    manifestStatus: parsed.status,
    private: typeof manifest.private === 'boolean' ? manifest.private : null,
    workspace: { member: false, ownerId: null, pattern: null, patterns },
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

function findOwningModule(filePath, modulesBySpecificity) {
  return modulesBySpecificity.find((module) => isWithinRoot(filePath, module.root)) || null;
}

function workspaceMembership(module, owners) {
  let selected = null;
  for (const owner of owners) {
    if (owner.id === module.id || !isWithinRoot(module.root, owner.root)) continue;
    const relativeRoot = owner.root === '.' ? module.root : posix.relative(owner.root, module.root);
    if (!relativeRoot || relativeRoot.startsWith('../')) continue;
    const pattern = matchWorkspaceRoot(relativeRoot, owner.workspace.patterns);
    if (!pattern) continue;
    if (!selected || rootDepth(owner.root) > rootDepth(selected.owner.root)) selected = { owner, pattern };
  }
  return selected;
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
        moduleIds: cycleMembers,
      },
    };
  }
  return result;
}

function addEdgeEvidence(edgeMap, from, to, type, confidence, evidence) {
  if (!from || !to || from === to) return;
  const key = edgeKey(from, to);
  if (!edgeMap.has(key)) {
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
  if (edge.evidence.length < MAX_EDGE_EVIDENCE) {
    edge.evidence.push(evidence);
    edge.evidenceKeys.add(evidenceKey);
  }
  if (evidence.kind === 'manifest-dependency') edge.counts.manifest += 1;
  else if (evidence.kind === 'file-dependency') edge.counts.file += 1;
  else if (evidence.kind === 'workspace-import') edge.counts.workspaceImport += 1;
}

function externalEntry(map, moduleIdValue, dependencyName) {
  const key = `${moduleIdValue}\u0000${dependencyName}`;
  if (!map.has(key)) {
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
  for (const [packageName, target] of packageModules) {
    if (specifier === packageName || specifier.startsWith(`${packageName}/`)) return target;
  }
  return null;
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

function finalModule(module, files, sourceSet, analyzedSourceSet, internalEdges, edgeList, externalList, unresolvedImports, position) {
  const moduleFiles = files.filter((filePath) => module.id === filePath.moduleId).map((item) => item.path);
  const outgoing = edgeList.filter((edge) => edge.from === module.id);
  const incoming = edgeList.filter((edge) => edge.to === module.id);
  return {
    id: module.id,
    name: module.name,
    packageName: module.packageName,
    root: module.root,
    kind: module.kind,
    manifestPath: module.manifestPath,
    manifestStatus: module.manifestStatus,
    private: module.private,
    workspace: module.workspace,
    boundary: module.boundary,
    publicApi: module.publicApi,
    entrypoints: module.entrypoints,
    position,
    files: moduleFiles,
    externalDependencies: externalList
      .filter((entry) => entry.moduleId === module.id)
      .map((entry) => ({
        name: entry.name,
        declaredTypes: [...entry.declaredTypes].sort(compareText),
        manifestEvidenceCount: entry.manifestEvidenceCount,
        importEvidenceCount: entry.importEvidenceCount,
        sampleFiles: [...entry.sampleFiles].sort(compareText).slice(0, MAX_EDGE_EVIDENCE),
      }))
      .sort((left, right) => compareText(left.name, right.name)),
    stats: {
      fileCount: moduleFiles.length,
      sourceFileCount: moduleFiles.filter((filePath) => sourceSet.has(filePath)).length,
      analyzedSourceFileCount: moduleFiles.filter((filePath) => analyzedSourceSet.has(filePath)).length,
      internalFileEdgeCount: internalEdges.get(module.id) || 0,
      incomingModuleCount: incoming.length,
      outgoingModuleCount: outgoing.length,
      incomingEvidenceCount: incoming.reduce((sum, edge) => sum + edge.evidenceCount, 0),
      outgoingEvidenceCount: outgoing.reduce((sum, edge) => sum + edge.evidenceCount, 0),
      unresolvedImportCount: moduleFiles.reduce((sum, filePath) => sum + (unresolvedImports[filePath]?.length || 0), 0),
    },
  };
}

/**
 * Build a deterministic, serializable architecture index from a repository tree,
 * available text content, and the existing file dependency graph.
 */
export function buildArchitectureIndex(allFiles = [], codeFiles = [], dependencyGraph = {}, options = {}) {
  const normalizedCodeFiles = (Array.isArray(codeFiles) ? codeFiles : [])
    .filter((file) => file && typeof file.content === 'string')
    .map((file) => ({ path: normalizePath(file.path), content: file.content }))
    .filter((file) => file.path)
    .sort((left, right) => compareText(left.path, right.path) || compareText(left.content, right.content));
  const contentByPath = new Map();
  for (const file of normalizedCodeFiles) if (!contentByPath.has(file.path)) contentByPath.set(file.path, file.content);
  const inputFiles = Array.isArray(allFiles) && allFiles.length ? allFiles : normalizedCodeFiles.map((file) => file.path);
  const files = uniqueSorted(inputFiles.map(normalizePath));
  const manifestPaths = files.filter((filePath) => posix.basename(filePath) === 'package.json');
  const manifestParse = new Map(manifestPaths.map((manifestPath) => [manifestPath, parseManifest(manifestPath, contentByPath)]));
  const modules = manifestPaths.map((manifestPath) => makeManifestModule(manifestPath, manifestParse.get(manifestPath)));

  const workspaceOwners = modules.filter((module) => module.workspace.patterns.length).sort((left, right) => rootDepth(left.root) - rootDepth(right.root) || compareText(left.root, right.root));
  for (const module of modules) {
    const membership = workspaceMembership(module, workspaceOwners);
    if (!membership) continue;
    module.workspace.member = true;
    module.workspace.ownerId = membership.owner.id;
    module.workspace.pattern = membership.pattern;
    if (!module.workspace.patterns.length) module.kind = 'workspace-package';
    module.boundary.evidence.push(`${membership.owner.manifestPath}#workspaces:${membership.pattern}`);
  }

  let modulesBySpecificity = [...modules].sort((left, right) => rootDepth(right.root) - rootDepth(left.root) || compareText(left.root, right.root));
  const uncoveredFiles = files.filter((filePath) => !findOwningModule(filePath, modulesBySpecificity));
  const fallbackRoots = uniqueSorted(uncoveredFiles.map(fallbackRoot));
  for (const root of fallbackRoots) modules.push(makeFallbackModule(root));
  if (!modules.length && files.length) modules.push(makeFallbackModule('.'));

  modules.sort((left, right) => rootDepth(left.root) - rootDepth(right.root) || compareText(left.root, right.root));
  modulesBySpecificity = [...modules].sort((left, right) => rootDepth(right.root) - rootDepth(left.root) || compareText(left.root, right.root));
  const fileAssignments = files.map((filePath) => ({ path: filePath, moduleId: findOwningModule(filePath, modulesBySpecificity)?.id || null }));
  const fileToModule = Object.fromEntries(fileAssignments.map((item) => [item.path, item.moduleId]));

  const packageGroups = new Map();
  for (const module of modules) {
    if (!module.packageName) continue;
    if (!packageGroups.has(module.packageName)) packageGroups.set(module.packageName, []);
    packageGroups.get(module.packageName).push(module);
  }
  const packageModules = [...packageGroups.entries()]
    .filter(([, matches]) => matches.length === 1)
    .map(([packageName, matches]) => [packageName, matches[0]])
    .sort((left, right) => right[0].length - left[0].length || compareText(left[0], right[0]));

  const edgeMap = new Map();
  const externalMap = new Map();
  for (const module of modules) {
    for (const declared of module.manifestDependencies) {
      const target = packageModules.find(([packageName]) => packageName === declared.name)?.[1] || null;
      if (target && target.id !== module.id) {
        addEdgeEvidence(edgeMap, module.id, target.id, declared.type, 1, {
          kind: 'manifest-dependency',
          manifestPath: module.manifestPath,
          dependencyName: declared.name,
          section: declared.section,
          requestedVersion: declared.requestedVersion,
        });
      } else if (!target) {
        const entry = externalEntry(externalMap, module.id, declared.name);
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
        });
      }
    }
  }

  const graphExternal = normalizedArrayRecord(dependencyGraph?.externalDependencies);
  for (const fromFile of Object.keys(graphExternal).map(normalizePath).filter(Boolean).sort(compareText)) {
    const fromModule = fileToModule[fromFile];
    if (!fromModule) continue;
    for (const specifier of uniqueSorted(graphExternal[fromFile] || [])) {
      const target = packageForSpecifier(specifier, packageModules);
      if (target && target.id !== fromModule) {
        addEdgeEvidence(edgeMap, fromModule, target.id, 'workspace-import', 0.9, {
          kind: 'workspace-import', fromFile, specifier, packageName: target.packageName,
        });
      } else if (!target) {
        const entry = externalEntry(externalMap, fromModule, specifier);
        entry.importEvidenceCount += 1;
        entry.sampleFiles.add(fromFile);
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
  const externalList = [...externalMap.values()].sort((left, right) => compareText(left.moduleId, right.moduleId) || compareText(left.name, right.name));
  const unresolvedImports = normalizedArrayRecord(dependencyGraph?.unresolvedImports);
  const modulePositions = analyzeModulePositions(modules.map((module) => module.id), moduleEdges);
  const finalModules = modules.map((module) => finalModule(
    module,
    fileAssignments,
    sourceSet,
    analyzedSourceSet,
    internalEdges,
    moduleEdges,
    externalList,
    unresolvedImports,
    modulePositions[module.id],
  ));

  const parsedManifestCount = [...manifestParse.values()].filter((item) => item.status === 'parsed').length;
  const invalidManifests = manifestPaths.filter((manifestPath) => manifestParse.get(manifestPath).status === 'invalid');
  const missingManifestContents = manifestPaths.filter((manifestPath) => manifestParse.get(manifestPath).status === 'missing');
  const missingSourceFiles = graphFiles.filter((filePath) => !analyzedSourceSet.has(filePath));
  const assignedFiles = fileAssignments.filter((item) => item.moduleId).length;
  const graphTruncated = Boolean(dependencyGraph?.stats?.truncated || dependencyGraph?.coverage?.truncated || options.truncated);
  const analyzedBytes = normalizedCodeFiles.reduce((sum, file) => sum + byteLength(file.content), 0);
  const workspacePackageCount = finalModules.filter((module) => module.workspace.member).length;
  const externalImportCount = countEntries(graphExternal);
  const unresolvedImportCount = countEntries(unresolvedImports);
  const largeProjectReasons = [];
  const metric = (code, value, threshold) => { if (value >= threshold) largeProjectReasons.push({ code, value, threshold }); };
  metric('file-count', files.length, LARGE_PROJECT_THRESHOLDS.fileCount);
  metric('source-file-count', graphFiles.length, LARGE_PROJECT_THRESHOLDS.sourceFileCount);
  metric('module-count', finalModules.length, LARGE_PROJECT_THRESHOLDS.moduleCount);
  metric('analyzed-bytes', analyzedBytes, LARGE_PROJECT_THRESHOLDS.analyzedBytes);
  metric('file-edge-count', fileEdgeCount, LARGE_PROJECT_THRESHOLDS.fileEdgeCount);
  if (graphTruncated) largeProjectReasons.push({ code: 'truncated-analysis', value: true, threshold: false });

  const sourceCoverage = {
    analyzed: analyzedSourceSet.size,
    total: graphFiles.length,
    ratio: ratio(analyzedSourceSet.size, graphFiles.length),
    truncated: graphTruncated || analyzedSourceSet.size < graphFiles.length,
    missingSample: missingSourceFiles.slice(0, MAX_COVERAGE_SAMPLE),
  };
  const manifestCoverage = {
    parsed: parsedManifestCount,
    total: manifestPaths.length,
    ratio: ratio(parsedManifestCount, manifestPaths.length),
    invalid: invalidManifests.length,
    missingContent: missingManifestContents.length,
  };
  const assignmentCoverage = {
    assigned: assignedFiles,
    total: files.length,
    ratio: ratio(assignedFiles, files.length),
  };
  const dependencyCoverage = {
    assigned: assignedFileEdgeCount,
    total: fileEdgeCount,
    ratio: ratio(assignedFileEdgeCount, fileEdgeCount),
  };

  return {
    schemaVersion: ARCHITECTURE_SCHEMA_VERSION,
    resolverVersion: ARCHITECTURE_RESOLVER_VERSION,
    sourceRevision: options.sourceRevision || null,
    mode: 'architecture',
    profile: {
      fileCount: files.length,
      sourceFileCount: graphFiles.length,
      analyzedSourceFileCount: analyzedSourceSet.size,
      analyzedBytes,
      maxPathDepth: files.reduce((maximum, filePath) => Math.max(maximum, filePath.split('/').length), 0),
      manifestCount: manifestPaths.length,
      packageCount: finalModules.filter((module) => module.manifestPath).length,
      workspacePackageCount,
      moduleCount: finalModules.length,
      fileEdgeCount,
      moduleEdgeCount: moduleEdges.length,
      externalImportCount,
      unresolvedImportCount,
      truncated: graphTruncated,
      largeProject: largeProjectReasons.length > 0,
      recommendedMode: largeProjectReasons.length ? 'architecture' : 'standard',
      largeProjectReasons,
    },
    coverage: {
      complete: sourceCoverage.ratio === 1
        && manifestCoverage.ratio === 1
        && assignmentCoverage.ratio === 1
        && dependencyCoverage.ratio === 1
        && !graphTruncated,
      source: sourceCoverage,
      manifests: manifestCoverage,
      assignments: assignmentCoverage,
      dependencies: dependencyCoverage,
    },
    modules: finalModules,
    moduleEdges,
    fileToModule,
    diagnostics: {
      invalidManifests: invalidManifests.map((manifestPath) => ({
        path: manifestPath,
        error: manifestParse.get(manifestPath).error,
      })),
      missingManifestContents,
      duplicatePackageNames: [...packageGroups.entries()]
        .filter(([, matches]) => matches.length > 1)
        .map(([name, matches]) => ({ name, moduleIds: matches.map((module) => module.id).sort(compareText) }))
        .sort((left, right) => compareText(left.name, right.name)),
    },
  };
}
