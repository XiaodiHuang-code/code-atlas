export function projectArchitectureIndex(repoData, fileOverviewData) {
  return fileOverviewData?.architectureIndex
    || repoData?.architectureIndex
    || repoData?.dependencyGraph?.architectureIndex
    || null;
}

export function effectiveProjectMode(index, preference = 'auto') {
  if (preference === 'architecture' || preference === 'standard') return preference;
  return index?.profile?.recommendedMode === 'architecture' ? 'architecture' : 'standard';
}

export function architectureIndexNeedsRelationRefresh(index) {
  if (!index || typeof index !== 'object') return false;
  const schemaVersion = Number(index.schemaVersion || 0);
  const relations = index.coverage?.relations;
  return schemaVersion < 6 || !relations || typeof relations !== 'object';
}

function coverageNumber(...values) {
  for (const value of values) {
    if (value === undefined || value === null || value === '') continue;
    const number = Number(value);
    if (Number.isFinite(number) && number >= 0) return number;
  }
  return null;
}

function coverageRatio(value) {
  const number = coverageNumber(value);
  if (number === null) return null;
  return Math.max(0, Math.min(1, number > 1 ? number / 100 : number));
}

function coveragePercent(ratio) {
  if (ratio === null) return null;
  if (ratio >= 1) return 100;
  return Math.min(99, Math.round(ratio * 100));
}

function normalizeCoverageMetric(rawMetric, fallback = {}) {
  const metric = rawMetric && typeof rawMetric === 'object' ? rawMetric : {};
  const completed = coverageNumber(
    metric.scanned,
    metric.analyzed,
    metric.parsed,
    metric.assigned,
    metric.completed,
    metric.done,
    fallback.completed,
  );
  const total = coverageNumber(metric.total, fallback.total);
  const explicitRatio = coverageRatio(metric.ratio ?? metric.percent ?? fallback.ratio);
  const ratio = explicitRatio ?? (completed !== null && total !== null
    ? (total === 0 ? 1 : Math.max(0, Math.min(1, completed / total)))
    : null);
  const known = ratio !== null || (completed !== null && total !== null);
  const truncated = metric.truncated === true
    || metric.complete === false
    || (coverageNumber(metric.failed) || 0) > 0
    || (known && ratio !== null && ratio < 1);

  return {
    completed,
    total,
    ratio,
    // Never round an incomplete metric up to 100%. A single missing file in a
    // large repository must remain visible in the compact percentage.
    percent: coveragePercent(ratio),
    known,
    complete: known && !truncated && ratio === 1,
    truncated,
  };
}

/**
 * Present architecture coverage as two independent questions:
 * 1. Did every supported source participate in the lightweight relationship scan?
 * 2. How much source received the more expensive detailed analysis?
 *
 * Older snapshots only contain `coverage.source`. In those snapshots source coverage
 * was also the boundary of the relationship graph, so it is the safest fallback for
 * both metrics instead of claiming that their module graph is complete.
 */
export function normalizeArchitectureCoverage(coverage = {}, profile = {}) {
  const source = coverage?.source && typeof coverage.source === 'object' ? coverage.source : null;
  const relationsRaw = coverage?.relations
    || coverage?.relationshipScan
    || coverage?.relationships
    || source;
  const deepReadRaw = coverage?.deepRead
    || coverage?.deepAnalysis
    || source;
  const sourceTotal = coverageNumber(profile?.sourceFileCount, profile?.sourceFiles);
  const profileCoverage = typeof profile?.coverage === 'object'
    ? profile.coverage?.percent
    : (profile?.coverage ?? profile?.analysisCoverage);

  const relations = normalizeCoverageMetric(relationsRaw, {
    completed: coverageNumber(
      profile?.relationScannedSourceFileCount,
      profile?.scannedSourceFileCount,
      !relationsRaw ? profile?.analyzedSourceFileCount : null,
    ),
    total: sourceTotal,
    ratio: !relationsRaw ? profileCoverage : null,
  });
  const deepRead = normalizeCoverageMetric(deepReadRaw, {
    completed: coverageNumber(profile?.analyzedSourceFileCount),
    total: sourceTotal,
    ratio: !deepReadRaw ? profileCoverage : null,
  });

  const manifests = normalizeCoverageMetric(coverage?.manifests);
  const assignments = normalizeCoverageMetric(coverage?.assignments);
  const dependencies = normalizeCoverageMetric(coverage?.dependencies);
  const graphStages = {
    relations,
    manifests,
    assignments,
    dependencies,
  };
  const knownGraphStages = Object.values(graphStages).filter((metric) => metric.known);
  const graphRatio = knownGraphStages.length
    ? Math.min(...knownGraphStages.map((metric) => metric.ratio))
    : null;

  // A complete source scan is necessary but not sufficient for a complete module
  // graph: manifests must parse, files must have owners, and detected file edges
  // must map into module edges. `coverage.complete` is the schema's authoritative
  // aggregate signal; the individual stages preserve useful diagnostics.
  const relationIncomplete = Boolean(
    profile?.truncated
    || profile?.partial
    || coverage?.complete === false
    || knownGraphStages.some((metric) => metric.truncated),
  );
  const deepReadIncomplete = deepRead.truncated;
  const graphPercent = coveragePercent(graphRatio);

  return {
    graph: {
      ratio: graphRatio,
      percent: relationIncomplete && graphPercent === 100 ? null : graphPercent,
      known: knownGraphStages.length > 0 || typeof coverage?.complete === 'boolean',
      complete: !relationIncomplete
        && (coverage?.complete === true || (knownGraphStages.length > 0 && knownGraphStages.every((metric) => metric.complete))),
      incomplete: relationIncomplete,
      stages: graphStages,
    },
    relations: {
      ...relations,
      legacy: !coverage?.relations && !coverage?.relationshipScan && !coverage?.relationships && Boolean(source),
    },
    deepRead: {
      ...deepRead,
      legacy: !coverage?.deepRead && !coverage?.deepAnalysis && Boolean(source),
    },
    relationIncomplete,
    deepReadIncomplete,
  };
}

export function deriveModuleGraphPositions(rawModules = [], rawEdges = []) {
  const moduleIds = [...new Set((rawModules || []).map((module) => module?.id).filter(Boolean))].sort();
  const moduleSet = new Set(moduleIds);
  const incoming = new Map(moduleIds.map((id) => [id, new Set()]));
  const outgoing = new Map(moduleIds.map((id) => [id, new Set()]));
  const incomingEvidence = new Map(moduleIds.map((id) => [id, 0]));
  const outgoingEvidence = new Map(moduleIds.map((id) => [id, 0]));
  for (const edge of rawEdges || []) {
    if (!edge || !moduleSet.has(edge.from) || !moduleSet.has(edge.to) || edge.from === edge.to) continue;
    outgoing.get(edge.from).add(edge.to);
    incoming.get(edge.to).add(edge.from);
    const weight = Math.max(0, Number(edge.weight ?? edge.evidenceCount) || 0);
    outgoingEvidence.set(edge.from, outgoingEvidence.get(edge.from) + weight);
    incomingEvidence.set(edge.to, incomingEvidence.get(edge.to) + weight);
  }

  const visited = new Set();
  const finishOrder = [];
  for (const start of moduleIds) {
    if (visited.has(start)) continue;
    visited.add(start);
    const stack = [{ id: start, neighbors: [...outgoing.get(start)].sort(), cursor: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.cursor < frame.neighbors.length) {
        const next = frame.neighbors[frame.cursor++];
        if (!visited.has(next)) {
          visited.add(next);
          stack.push({ id: next, neighbors: [...outgoing.get(next)].sort(), cursor: 0 });
        }
      } else {
        finishOrder.push(frame.id);
        stack.pop();
      }
    }
  }

  const cycleMembers = new Set();
  const assigned = new Set();
  for (let index = finishOrder.length - 1; index >= 0; index -= 1) {
    const start = finishOrder[index];
    if (assigned.has(start)) continue;
    const component = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length) {
      const current = stack.pop();
      component.push(current);
      for (const next of [...incoming.get(current)].sort().reverse()) {
        if (assigned.has(next)) continue;
        assigned.add(next);
        stack.push(next);
      }
    }
    if (component.length > 1) component.forEach((id) => cycleMembers.add(id));
  }

  return Object.fromEntries(moduleIds.map((id) => {
    const incomingModuleIds = [...incoming.get(id)].sort();
    const outgoingModuleIds = [...outgoing.get(id)].sort();
    const inDegree = incomingModuleIds.length;
    const outDegree = outgoingModuleIds.length;
    const totalDegree = new Set([...incomingModuleIds, ...outgoingModuleIds]).size;
    const primaryRole = inDegree === 0 && outDegree === 0
      ? 'isolated'
      : inDegree === 0 ? 'entry' : outDegree === 0 ? 'foundation' : 'hub';
    const roles = [primaryRole];
    if ((primaryRole === 'entry' || primaryRole === 'foundation') && totalDegree === 1) roles.push('leaf');
    if (cycleMembers.has(id)) roles.push('cycle');
    return [id, {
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
      cycle: { member: cycleMembers.has(id) },
    }];
  }));
}

const MODULE_ANALYSIS_SOURCE_RE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|kts|swift|c|cc|cpp|cxx|h|hpp|cs|rb|php|lua|ex|exs|scala|sh|bash|zsh|vue|svelte)$/i;
const MODULE_ANALYSIS_CONTEXT_RE = /(?:^|\/)(?:package\.json|readme(?:\.[^/]*)?|pyproject\.toml|cargo\.toml|go\.mod)$/i;
const MODULE_ANALYSIS_SKIP_RE = /(?:^|\/)(?:node_modules|vendor|dist|build|coverage)(?:\/|$)|\.(?:min\.[cm]?js|map|lock)$/i;

function uniquePaths(values = []) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.replace(/^\.\//, '')))];
}

function targetPath(root, target) {
  if (typeof target !== 'string') return '';
  const clean = target.replace(/^\.\//, '').replace(/\\/g, '/');
  if (!clean || clean.startsWith('../') || clean.startsWith('/')) return '';
  if (!root || root === '.' || clean === root || clean.startsWith(`${root}/`)) return clean;
  return `${root}/${clean}`;
}

function entrypointTargets(module) {
  const result = [];
  const visit = (value) => {
    if (typeof value === 'string') result.push(targetPath(module?.root, value));
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      if (value.path) visit(value.path);
      if (value.target) visit(value.target);
      if (value.targets) visit(value.targets);
    }
  };
  visit(module?.entrypoints);
  visit(module?.publicApi?.exports);
  visit(module?.publicApi?.bins);
  return uniquePaths(result);
}

function edgeEvidencePaths(index, moduleId) {
  const result = [];
  for (const edge of index?.moduleEdges || index?.edges || []) {
    if (edge?.from !== moduleId && edge?.to !== moduleId) continue;
    for (const evidence of edge.evidence || []) {
      if (!evidence || typeof evidence !== 'object') continue;
      result.push(evidence.fromFile, evidence.toFile, evidence.path);
    }
  }
  return uniquePaths(result);
}

/**
 * Pick a small, deterministic set of module files for an on-demand AI overview.
 * Static graph construction remains authoritative; these files only explain it.
 */
export function selectModuleAnalysisPaths(index, module, { maxFiles = 14 } = {}) {
  if (!module?.id) return [];
  const assignedFromIndex = Object.entries(index?.fileToModule || {})
    .filter(([, owner]) => (typeof owner === 'object' ? owner?.id : owner) === module.id)
    .map(([path]) => path);
  const files = uniquePaths([...(module.files || []), ...(module.filePaths || []), ...assignedFromIndex])
    .filter((path) => !MODULE_ANALYSIS_SKIP_RE.test(path))
    .filter((path) => MODULE_ANALYSIS_SOURCE_RE.test(path) || MODULE_ANALYSIS_CONTEXT_RE.test(path));
  const fileSet = new Set(files);
  const scores = new Map(files.map((path) => [path, MODULE_ANALYSIS_CONTEXT_RE.test(path) ? 70 : 30]));
  const mark = (paths, score) => paths.forEach((path) => {
    if (fileSet.has(path)) scores.set(path, Math.max(scores.get(path) || 0, score));
  });

  mark(uniquePaths([module.manifestPath]), 160);
  mark(files.filter((path) => /(?:^|\/)readme(?:\.[^/]*)?$/i.test(path)), 150);
  mark(entrypointTargets(module), 140);
  mark(edgeEvidencePaths(index, module.id), 125);
  mark(files.filter((path) => /(?:^|\/)(?:index|main|app|server|client|mod|lib)\.[^/]+$/i.test(path)), 100);

  return files
    .sort((left, right) => (scores.get(right) - scores.get(left)) || left.length - right.length || left.localeCompare(right))
    .slice(0, Math.max(1, maxFiles));
}

export function moduleSourceFiles(module, overview) {
  const sourceSet = new Set(overview?.files || overview?.allPyFiles || []);
  return [...new Set((module?.files || []).filter((filePath) => sourceSet.has(filePath)))].sort();
}

function count(record) {
  return Object.values(record || {}).reduce((total, values) => total + (values?.length || 0), 0);
}

export function scopeDependencyGraph(overview, module) {
  if (!overview || !module) return null;
  const files = moduleSourceFiles(module, overview);
  const fileSet = new Set(files);
  const dependencies = Object.fromEntries(files.map((filePath) => [
    filePath,
    [...new Set(overview.dependencies?.[filePath] || [])].filter((target) => fileSet.has(target)),
  ]));
  const externalDependencies = Object.fromEntries(files.flatMap((filePath) => {
    const values = overview.externalDependencies?.[filePath] || [];
    return values.length ? [[filePath, values]] : [];
  }));
  const unresolvedImports = Object.fromEntries(files.flatMap((filePath) => {
    const values = overview.unresolvedImports?.[filePath] || [];
    return values.length ? [[filePath, values]] : [];
  }));
  const analyzedFromGraph = files.filter((filePath) => overview.fileInfos?.some((item) => item.path === filePath)).length;
  const analyzed = analyzedFromGraph || (Number.isFinite(module.stats?.analyzedSourceFileCount)
    ? module.stats.analyzedSourceFileCount
    : 0);

  return {
    ...overview,
    files,
    allPyFiles: files,
    dependencies,
    externalDependencies,
    unresolvedImports,
    cycles: (overview.cycles || []).filter((cycle) => cycle.every((filePath) => fileSet.has(filePath))),
    fileInfos: (overview.fileInfos || []).filter((item) => fileSet.has(item.path)),
    callTreeData: null,
    architectureScope: {
      moduleId: module.id,
      moduleName: module.name,
      root: module.root,
      complete: analyzed >= files.length,
    },
    stats: {
      ...(overview.stats || {}),
      fileCount: files.length,
      analyzedFileCount: analyzed,
      edgeCount: count(dependencies),
      externalCount: count(externalDependencies),
      unresolvedCount: count(unresolvedImports),
      cycleCount: (overview.cycles || []).filter((cycle) => cycle.every((filePath) => fileSet.has(filePath))).length,
      truncated: analyzed < files.length,
    },
    coverage: {
      ...(overview.coverage || {}),
      analyzed,
      total: files.length,
      mode: 'module-scope',
      moduleId: module.id,
    },
    descriptions: null,
    aiDescriptionStatus: 'pending',
  };
}
